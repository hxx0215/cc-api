import { Effect, JsonSchema } from "effect"
import { Prompt } from "effect/unstable/ai"
import type { EffortLevel, ThinkingConfig } from "@anthropic-ai/claude-agent-sdk"
import { prepareTool } from "../../ai/ToolValidation.js"
import { InvalidRequest } from "../../domain/GatewayError.js"
import type { GenerationCommand } from "../GenerationCommand.js"
import {
  decodeRequest,
  isRecord,
  makeDataImage,
  makeUrlImage,
  parseJson,
  requireToolName,
  toolNameMap
} from "../shared.js"
import {
  ContentPart,
  FunctionCallItem,
  FunctionCallOutputItem,
  FunctionTool,
  MessageItem,
  ReasoningItem,
  Request,
  type ContentPart as ContentPartType,
  type FunctionTool as FunctionToolType,
  type MessageItem as MessageItemType
} from "./Schema.js"

type PromptMessage = Prompt.Message

const imagePart = (
  part: Extract<ContentPartType, { readonly type: "input_image" }>,
  parameter: string
): Effect.Effect<Prompt.FilePart, InvalidRequest> =>
  part.file_id !== undefined
    ? Effect.fail(
      new InvalidRequest({
        message: "OpenAI file_id images are not supported",
        parameter
      })
    )
    : part.image_url === undefined
    ? Effect.fail(
      new InvalidRequest({
        message: "input_image requires image_url",
        parameter
      })
    )
    : part.image_url.startsWith("data:")
    ? makeDataImage(part.image_url, parameter)
    : makeUrlImage(part.image_url, parameter)

const contentPart = (
  raw: unknown,
  parameter: string
): Effect.Effect<Prompt.TextPart | Prompt.FilePart, InvalidRequest> =>
  decodeRequest(ContentPart, raw).pipe(
    Effect.flatMap((part): Effect.Effect<Prompt.TextPart | Prompt.FilePart, InvalidRequest> =>
      part.type === "input_image"
        ? imagePart(part, parameter)
        : Effect.succeed(
          Prompt.makePart("text", {
            text: part.type === "refusal" ? part.refusal : part.text,
            ...(part.type === "refusal"
              ? { options: { openai: { type: "refusal" } } }
              : {})
          })
        )
    )
  )

const contentParts = (
  content: MessageItemType["content"],
  parameter: string
): Effect.Effect<ReadonlyArray<Prompt.TextPart | Prompt.FilePart>, InvalidRequest> =>
  typeof content === "string"
    ? Effect.succeed([Prompt.makePart("text", { text: content })])
    : Effect.forEach(content, (raw, index) =>
      contentPart(raw, `${parameter}.${index}`)
    )

const textOnly = (
  parts: ReadonlyArray<Prompt.TextPart | Prompt.FilePart>,
  parameter: string
): Effect.Effect<string, InvalidRequest> =>
  parts.some((part) => part.type === "file")
    ? Effect.fail(
      new InvalidRequest({
        message: `${parameter} does not accept images in this role`,
        parameter
      })
    )
    : Effect.succeed(
      parts
        .filter((part): part is Prompt.TextPart => part.type === "text")
        .map((part) => part.text)
        .join("\n")
    )

const messageItem = (
  raw: unknown,
  index: number
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  decodeRequest(MessageItem, raw).pipe(
    Effect.flatMap((item) =>
      contentParts(item.content, `input.${index}.content`).pipe(
        Effect.flatMap((parts): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
          item.role === "user"
            ? Effect.succeed<ReadonlyArray<PromptMessage>>([
              Prompt.makeMessage("user", { content: parts })
            ])
            : item.role === "assistant"
            ? Effect.succeed<ReadonlyArray<PromptMessage>>([
              Prompt.makeMessage("assistant", { content: parts })
            ])
            : textOnly(parts, `input.${index}.content`).pipe(
              Effect.map((content): ReadonlyArray<PromptMessage> => [
                Prompt.makeMessage("system", {
                  content,
                  ...(item.role === "developer"
                    ? { options: { openai: { role: "developer" } } }
                    : {})
                })
              ])
            )
        )
      )
    )
  )

const functionCallItem = (
  raw: unknown
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  decodeRequest(FunctionCallItem, raw).pipe(
    Effect.flatMap((item) =>
      parseJson(item.arguments, "function_call.arguments").pipe(
        Effect.map((params) => [
          Prompt.makeMessage("assistant", {
            content: [
              Prompt.makePart("tool-call", {
                id: item.call_id,
                name: item.name,
                params,
                providerExecuted: false
              })
            ]
          })
        ])
      )
    )
  )

const functionOutputItem = (
  raw: unknown,
  names: ReadonlyMap<string, string>
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  decodeRequest(FunctionCallOutputItem, raw).pipe(
    Effect.flatMap((item) =>
      requireToolName(names, item.call_id).pipe(
        Effect.map((name) => [
          Prompt.makeMessage("tool", {
            content: [
              Prompt.makePart("tool-result", {
                id: item.call_id,
                name,
                isFailure: false,
                result: item.output
              })
            ]
          })
        ])
      )
    )
  )

const reasoningItem = (
  raw: unknown
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  decodeRequest(ReasoningItem, raw).pipe(
    Effect.map((item) => {
      const content = (item.summary ?? []).map((summary) =>
        Prompt.makePart("reasoning", { text: summary.text })
      )
      return content.length === 0
        ? []
        : [Prompt.makeMessage("assistant", { content })]
    })
  )

const itemKind = (item: unknown): string | undefined =>
  isRecord(item) && typeof item.type === "string" ? item.type : undefined

const itemRole = (item: unknown): string | undefined =>
  isRecord(item) && typeof item.role === "string" ? item.role : undefined

const inputToolEntries = (
  input: ReadonlyArray<unknown>
): ReadonlyArray<readonly [string, string]> =>
  input.flatMap((item) =>
    isRecord(item) &&
      item.type === "function_call" &&
      typeof item.call_id === "string" &&
      typeof item.name === "string"
      ? [[item.call_id, item.name] as const]
      : []
  )

const inputMessages = (
  request: Request
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> => {
  const instructions = request.instructions === undefined || request.instructions === null
    ? []
    : [Prompt.makeMessage("system", { content: request.instructions })]
  return typeof request.input === "string"
    ? Effect.succeed([
      ...instructions,
      Prompt.makeMessage("user", {
        content: [Prompt.makePart("text", { text: request.input })]
      })
    ])
    : Effect.forEach(request.input, (item, index) => {
      const kind = itemKind(item)
      return kind === "function_call"
        ? functionCallItem(item)
        : kind === "function_call_output"
        ? functionOutputItem(item, toolNameMap(inputToolEntries(request.input as ReadonlyArray<unknown>)))
        : kind === "reasoning"
        ? reasoningItem(item)
        : kind === undefined || kind === "message"
        ? messageItem(item, index)
        : Effect.fail(
          new InvalidRequest({
            message: `Input item type '${kind}' is not supported`,
            parameter: `input.${index}`
          })
        )
    }).pipe(Effect.map((groups) => [...instructions, ...groups.flat()]))
}

const normalizeFunctionTool = (
  tool: FunctionToolType
): Effect.Effect<{
  readonly name: string
  readonly description?: string
  readonly parameters: JsonSchema.JsonSchema
}, InvalidRequest> => {
  const name = tool.function?.name ?? tool.name
  const description = tool.function?.description ?? tool.description
  const parameters = tool.function?.parameters ?? tool.parameters ?? {
    type: "object",
    properties: {}
  }
  return name === undefined
    ? Effect.fail(
      new InvalidRequest({
        message: "Function tool requires a name",
        parameter: "tools"
      })
    )
    : Effect.succeed({
      name,
      ...(description === undefined ? {} : { description }),
      parameters: parameters as JsonSchema.JsonSchema
    })
}

const prepareTools = (
  rawTools: ReadonlyArray<unknown>
): Effect.Effect<GenerationCommand["tools"], InvalidRequest> =>
  Effect.forEach(rawTools, (raw, index) =>
    isRecord(raw) && raw.type !== "function"
      ? Effect.fail(
        new InvalidRequest({
          message: `Tool type '${String(raw.type)}' is not supported`,
          parameter: `tools.${index}`
        })
      )
      : decodeRequest(FunctionTool, raw).pipe(
        Effect.flatMap(normalizeFunctionTool)
      )
  ).pipe(
    Effect.flatMap((definitions) => {
      const names = definitions.map((definition) => definition.name)
      const duplicate = names.find((name, index) => names.indexOf(name) !== index)
      return duplicate === undefined
        ? Effect.forEach(definitions, (definition) =>
          prepareTool(
            definition.name,
            definition.description,
            definition.parameters
          ).pipe(
            Effect.mapError((error) =>
              new InvalidRequest({
                message: `${definition.name}: ${error.message}`,
                parameter: "tools"
              })
            )
          )
        )
        : Effect.fail(
          new InvalidRequest({ message: `Duplicate tool name '${duplicate}'` })
        )
    })
  )

const toolChoice = (
  request: Request,
  names: ReadonlyArray<string>
): Effect.Effect<GenerationCommand["toolChoice"], InvalidRequest> => {
  const value = request.tool_choice
  const mapped: GenerationCommand["toolChoice"] = value === undefined
    ? "auto"
    : typeof value === "string"
    ? value
    : { tool: value.name }
  const selected = typeof mapped === "object" && "tool" in mapped
    ? mapped.tool
    : undefined
  return selected !== undefined && !names.includes(selected)
    ? Effect.fail(
      new InvalidRequest({
        message: `tool_choice references unknown tool '${selected}'`,
        parameter: "tool_choice"
      })
    )
    : mapped === "required" && names.length === 0
    ? Effect.fail(
      new InvalidRequest({
        message: "tool_choice requires at least one tool",
        parameter: "tool_choice"
      })
    )
    : Effect.succeed(mapped)
}

const hasReplay = (request: Request): boolean =>
  Array.isArray(request.input) &&
  (request.input.length > 1 ||
    request.input.some((item) => {
      const kind = itemKind(item)
      const role = itemRole(item)
      return kind === "function_call" ||
        kind === "function_call_output" ||
        kind === "reasoning" ||
        role === "assistant" ||
        role === "system" ||
        role === "developer"
    }))

const effort = (request: Request): EffortLevel | undefined => {
  const value = request.reasoning?.effort
  return value === undefined || value === "none"
    ? undefined
    : value === "minimal"
    ? "low"
    : value
}

const thinking = (request: Request): ThinkingConfig | undefined => {
  const value = request.reasoning
  return value === undefined
    ? undefined
    : value.effort === "none"
    ? { type: "disabled" }
    : {
      type: "adaptive",
      ...(value.summary === "none" ? { display: "omitted" as const } : {}),
      ...(value.summary !== undefined && value.summary !== "none"
        ? { display: "summarized" as const }
        : {})
    }
}

const ignoredFields = (request: Request): ReadonlyArray<string> => [
  ...(request.store === undefined ? [] : ["store"]),
  ...(request.temperature === undefined ? [] : ["temperature"]),
  ...(request.top_p === undefined ? [] : ["top_p"]),
  ...(request.truncation === undefined ? [] : ["truncation"]),
  ...(request.parallel_tool_calls === undefined ? [] : ["parallel_tool_calls"]),
  ...(request.service_tier === undefined ? [] : ["service_tier"]),
  ...(request.metadata === undefined ? [] : ["metadata"]),
  ...(request.text === undefined ? [] : ["text"])
]

export const decode = (
  input: unknown
): Effect.Effect<GenerationCommand, InvalidRequest> =>
  Effect.gen(function*() {
    const request = yield* decodeRequest(Request, input)
    yield* request.stream === true
      ? Effect.fail(
        new InvalidRequest({
          message: "Streaming is not supported",
          parameter: "stream"
        })
      )
      : Effect.void
    yield* request.background === true
      ? Effect.fail(
        new InvalidRequest({
          message: "Background responses are not supported",
          parameter: "background"
        })
      )
      : Effect.void
    yield* request.max_output_tokens !== undefined && request.max_output_tokens <= 0
      ? Effect.fail(
        new InvalidRequest({
          message: "max_output_tokens must be greater than zero",
          parameter: "max_output_tokens"
        })
      )
      : Effect.void
    const referencesState = request.previous_response_id !== undefined &&
        request.previous_response_id !== null ||
      request.conversation !== undefined && request.conversation !== null
    yield* referencesState && !hasReplay(request)
      ? Effect.fail(
        new InvalidRequest({
          message: "previous_response_id or conversation requires replayed input history"
        })
      )
      : Effect.void
    const tools = yield* prepareTools(request.tools ?? [])
    const choice = yield* toolChoice(request, tools.map((tool) => tool.name))
    const messages = yield* inputMessages(request)
    const mappedThinking = thinking(request)
    const mappedEffort = effort(request)
    return {
      model: request.model,
      prompt: Prompt.fromMessages(messages),
      tools,
      toolChoice: choice,
      settings: {
        protocol: "openai",
        stopSequences: [],
        ...(request.max_output_tokens === undefined
          ? {}
          : { maxOutputTokens: request.max_output_tokens }),
        ...(mappedThinking === undefined ? {} : { thinking: mappedThinking }),
        ...(mappedEffort === undefined ? {} : { effort: mappedEffort })
      },
      ignoredFields: ignoredFields(request)
    }
  })
