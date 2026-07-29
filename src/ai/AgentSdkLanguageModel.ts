import {
  Effect,
  Stream
} from "effect"
import {
  AiError,
  IdGenerator,
  LanguageModel,
  Response
} from "effect/unstable/ai"
import type {
  SDKAssistantMessageError,
  SDKMessage,
  SDKResultError,
  SDKResultSuccess
} from "@anthropic-ai/claude-agent-sdk"
import type { AgentSdkService } from "./AgentSdk.js"
import { buildAgentPrompt, type RepairContext } from "./Transcript.js"
import {
  validateStructuredOutput,
  type StructuredOutputError,
  type ValidatedPart
} from "./StructuredOutput.js"
import {
  type GatewayError,
  InternalFailure,
  ModelNotFound,
  UpstreamFailure,
  UpstreamInvalidResponse
} from "../domain/GatewayError.js"
import type { GenerationCommand } from "../protocol/GenerationCommand.js"
import { isRecord } from "../protocol/shared.js"

interface Attempt {
  readonly result: SDKResultSuccess
  readonly messages: ReadonlyArray<SDKMessage>
}

interface SelectedAttempt {
  readonly attempt: Attempt
  readonly parts: ReadonlyArray<ValidatedPart>
  readonly usages: ReadonlyArray<SDKResultSuccess["usage"]>
  readonly repairCount: number
}

interface UsageTotals {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

const aiMetadata = (error: GatewayError): Record<string, unknown> => ({
  tag: error._tag,
  ...(error._tag === "UpstreamFailure" ? { kind: error.kind } : {}),
  ...(error._tag === "ModelNotFound" ? { model: error.model } : {}),
  ...(error._tag === "UpstreamFailure" && error.model !== undefined
    ? { model: error.model }
    : {})
})

const toAiError = (error: GatewayError): AiError.AiError =>
  new AiError.AiError({
    module: "AgentSdkLanguageModel",
    method: "generateText",
    reason: new AiError.UnknownError({
      description: error.message,
      metadata: { cc_api: aiMetadata(error) }
    })
  })

const upstreamKind = (
  error: SDKAssistantMessageError
): UpstreamFailure["kind"] => {
  switch (error) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
      return "authentication"
    case "billing_error":
      return "billing"
    case "invalid_request":
      return "invalid_request"
    case "model_not_found":
      return "model_not_found"
    case "overloaded":
      return "overloaded"
    case "rate_limit":
      return "rate_limit"
    default:
      return "unknown"
  }
}

const assistantFailure = (
  messages: ReadonlyArray<SDKMessage>,
  model: string
): UpstreamFailure | undefined => {
  const error = messages.find(
    (message) => message.type === "assistant" && message.error !== undefined
  )
  return error?.type === "assistant" && error.error !== undefined
    ? new UpstreamFailure({
      kind: upstreamKind(error.error),
      message: "Claude rejected the model request",
      ...(error.error === "model_not_found" ? { model } : {})
    })
    : undefined
}

const resultFailure = (
  result: SDKResultError,
  model: string
): UpstreamFailure =>
  new UpstreamFailure({
    kind: result.terminal_reason === "model_error"
      ? "unknown"
      : result.terminal_reason === "api_error"
      ? "transport"
      : "unknown",
    message: "Claude Agent SDK did not complete the request",
    ...(result.terminal_reason === "model_error" ? { model } : {})
  })

const resultMessage = (
  messages: ReadonlyArray<SDKMessage>,
  model: string
): Effect.Effect<SDKResultSuccess, GatewayError> => {
  const result = messages.reduceRight<SDKMessage | undefined>(
    (selected, message) =>
      selected ?? (message.type === "result" ? message : undefined),
    undefined
  )
  const assistantError = assistantFailure(messages, model)
  return assistantError !== undefined
    ? Effect.fail(assistantError)
    : result === undefined || result.type !== "result"
    ? Effect.fail(
      new UpstreamInvalidResponse({
        message: "Claude Agent SDK returned no result message"
      })
    )
    : result.subtype === "success"
    ? Effect.succeed(result)
    : Effect.fail(resultFailure(result, model))
}

const runAttempt = (
  sdk: AgentSdkService,
  command: GenerationCommand,
  options: LanguageModel.ProviderOptions,
  repair?: RepairContext
): Effect.Effect<Attempt, GatewayError> =>
  Effect.gen(function*() {
    const prompt = yield* buildAgentPrompt(
      options.prompt,
      command.tools,
      options.toolChoice,
      command.settings,
      repair
    )
    const messages = yield* sdk.run({
      message: prompt.message,
      options: {
        model: command.model,
        systemPrompt: prompt.systemPrompt,
        outputFormat: {
          type: "json_schema",
          schema: prompt.outputSchema
        },
        ...(command.settings.thinking === undefined
          ? {}
          : { thinking: command.settings.thinking }),
        ...(command.settings.effort === undefined
          ? {}
          : { effort: command.settings.effort })
      }
    })
    const result = yield* resultMessage(messages, command.model)
    return { result, messages }
  })

const validateAttempt = (
  attempt: Attempt,
  command: GenerationCommand,
  choice: LanguageModel.ToolChoice<string>
): Effect.Effect<ReadonlyArray<ValidatedPart>, StructuredOutputError> =>
  validateStructuredOutput(
    attempt.result.structured_output,
    command.tools,
    choice
  )

const selectAttempt = (
  sdk: AgentSdkService,
  command: GenerationCommand,
  options: LanguageModel.ProviderOptions
): Effect.Effect<SelectedAttempt, GatewayError> =>
  Effect.gen(function*() {
    const first = yield* runAttempt(sdk, command, options)
    return yield* validateAttempt(first, command, options.toolChoice).pipe(
      Effect.matchEffect({
        onSuccess: (parts) => Effect.succeed({
          attempt: first,
          parts,
          usages: [first.result.usage],
          repairCount: 0
        }),
        onFailure: (failure) =>
          Effect.gen(function*() {
            const second = yield* runAttempt(sdk, command, options, {
              reason: failure.message,
              previousOutput: first.result.structured_output
            })
            const parts = yield* validateAttempt(
              second,
              command,
              options.toolChoice
            ).pipe(
              Effect.mapError(() =>
                new UpstreamInvalidResponse({
                  message: "Claude returned invalid structured output after one repair"
                })
              )
            )
            return {
              attempt: second,
              parts,
              usages: [first.result.usage, second.result.usage],
              repairCount: 1
            }
          })
      })
    )
  })

const reasoningParts = (
  messages: ReadonlyArray<SDKMessage>
): ReadonlyArray<Response.ReasoningPartEncoded> =>
  messages.flatMap((message) =>
    message.type === "assistant" && message.parent_tool_use_id === null
      ? message.message.content.flatMap((block): ReadonlyArray<Response.ReasoningPartEncoded> =>
        block.type === "thinking"
          ? [{
            type: "reasoning" as const,
            text: block.thinking,
            metadata: {
              anthropic: {
                type: "thinking",
                signature: block.signature
              }
            }
          }]
          : block.type === "redacted_thinking"
          ? [{
            type: "reasoning" as const,
            text: "",
            metadata: {
              anthropic: {
                type: "redacted_thinking",
                data: block.data
              }
            }
          }]
          : []
      )
      : []
  )

const addUsage = (left: UsageTotals, right: UsageTotals): UsageTotals => ({
  input: left.input + right.input,
  output: left.output + right.output,
  cacheRead: left.cacheRead + right.cacheRead,
  cacheWrite: left.cacheWrite + right.cacheWrite
})

const usageTotals = (
  usages: ReadonlyArray<SDKResultSuccess["usage"]>
): UsageTotals =>
  usages
    .map((usage) => ({
      input: usage.input_tokens,
      output: usage.output_tokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens
    }))
    .reduce(addUsage, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

interface StopState {
  readonly parts: ReadonlyArray<ValidatedPart>
  readonly stopped: boolean
  readonly sequence?: string
}

const firstStop = (
  text: string,
  sequences: ReadonlyArray<string>
): { readonly index: number; readonly sequence: string } | undefined =>
  sequences
    .map((sequence) => ({ index: text.indexOf(sequence), sequence }))
    .filter((entry) => entry.index >= 0)
    .reduce<{ readonly index: number; readonly sequence: string } | undefined>(
      (selected, entry) =>
        selected === undefined || entry.index < selected.index ? entry : selected,
      undefined
    )

const applyStopSequences = (
  parts: ReadonlyArray<ValidatedPart>,
  sequences: ReadonlyArray<string>
): StopState =>
  parts.reduce<StopState>((state, part) => {
    const stop = part.type === "text" ? firstStop(part.text, sequences) : undefined
    return state.stopped
      ? state
      : stop === undefined
      ? { ...state, parts: [...state.parts, part] }
      : {
        parts: stop.index === 0
          ? state.parts
          : [
            ...state.parts,
            {
              type: "text",
              text: part.type === "text" ? part.text.slice(0, stop.index) : ""
            }
          ],
        stopped: true,
        sequence: stop.sequence
      }
  }, { parts: [], stopped: false })

const finishReason = (
  stopped: boolean,
  parts: ReadonlyArray<ValidatedPart>,
  result: SDKResultSuccess
): Response.FinishReason =>
  stopped
    ? "stop"
    : result.stop_reason === "max_tokens"
    ? "length"
    : parts.some((part) => part.type === "tool_call")
    ? "tool-calls"
    : "stop"

const encodeParts = (
  selected: SelectedAttempt,
  command: GenerationCommand
): Effect.Effect<Array<Response.PartEncoded>, never, IdGenerator.IdGenerator> =>
  Effect.gen(function*() {
    const idGenerator = yield* IdGenerator.IdGenerator
    const responseId = `resp_${yield* idGenerator.generateId()}`
    const stopped = applyStopSequences(
      selected.parts,
      command.settings.stopSequences
    )
    const content = yield* Effect.forEach(stopped.parts, (part) =>
      part.type === "text"
        ? Effect.succeed<Response.PartEncoded>({
          type: "text",
          text: part.text
        })
        : idGenerator.generateId().pipe(
          Effect.map((id): Response.PartEncoded => ({
            type: "tool-call",
            id: `toolu_${id}`,
            name: part.name,
            params: part.arguments,
            providerExecuted: false
          }))
        )
    )
    const usage = usageTotals(selected.usages)
    const metadata: Response.ResponseMetadataPartEncoded = {
      type: "response-metadata",
      id: responseId,
      modelId: command.model
    }
    const finish: Response.FinishPartEncoded = {
      type: "finish",
      reason: finishReason(stopped.stopped, stopped.parts, selected.attempt.result),
      usage: {
        inputTokens: {
          uncached: usage.input,
          total: usage.input + usage.cacheRead + usage.cacheWrite,
          cacheRead: usage.cacheRead,
          cacheWrite: usage.cacheWrite
        },
        outputTokens: {
          total: usage.output
        }
      },
      metadata: {
        cc_api: {
          repair_count: selected.repairCount,
          sdk_stop_reason: selected.attempt.result.stop_reason,
          ...(stopped.sequence === undefined
            ? {}
            : { stop_sequence: stopped.sequence })
        }
      }
    }
    return [
      metadata,
      ...reasoningParts(selected.attempt.messages),
      ...content,
      finish
    ]
  })

const providerGenerate = (
  sdk: AgentSdkService,
  command: GenerationCommand,
  options: LanguageModel.ProviderOptions
): Effect.Effect<Array<Response.PartEncoded>, AiError.AiError, IdGenerator.IdGenerator> =>
  selectAttempt(sdk, command, options).pipe(
    Effect.flatMap((selected) => encodeParts(selected, command)),
    Effect.mapError(toAiError)
  )

const unsupportedStreamError = (): AiError.AiError =>
  toAiError(
    new InternalFailure({ message: "Streaming provider hook is disabled" })
  )

export const makeAgentSdkLanguageModel = (
  sdk: AgentSdkService,
  command: GenerationCommand
): Effect.Effect<LanguageModel.Service> =>
  LanguageModel.make({
    generateText: (options) => providerGenerate(sdk, command, options),
    streamText: () => Stream.fail(unsupportedStreamError())
  })

export const fromAiError = (error: AiError.AiError): GatewayError => {
  const metadata = "metadata" in error.reason && isRecord(error.reason.metadata.cc_api)
    ? error.reason.metadata.cc_api
    : undefined
  const tag = typeof metadata?.tag === "string" ? metadata.tag : undefined
  return tag === "UpstreamInvalidResponse"
    ? new UpstreamInvalidResponse({ message: error.reason.message })
    : tag === "ModelNotFound"
    ? new ModelNotFound({
      model: typeof metadata?.model === "string" ? metadata.model : "unknown"
    })
    : tag === "UpstreamFailure"
    ? new UpstreamFailure({
      kind: typeof metadata?.kind === "string"
        ? metadata.kind as UpstreamFailure["kind"]
        : "unknown",
      message: error.reason.message,
      ...(typeof metadata?.model === "string" ? { model: metadata.model } : {})
    })
    : error.reason._tag === "InvalidOutputError" ||
        error.reason._tag === "StructuredOutputError"
    ? new UpstreamInvalidResponse({ message: "Claude returned invalid output" })
    : new InternalFailure({ message: "Language model generation failed" })
}
