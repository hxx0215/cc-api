import { Effect, JsonSchema } from "effect"
import { Prompt } from "effect/unstable/ai"
import type { ThinkingConfig } from "@anthropic-ai/claude-agent-sdk"
import { prepareTool } from "../../ai/ToolValidation.js"
import { InvalidRequest } from "../../domain/GatewayError.js"
import type { GenerationCommand } from "../GenerationCommand.js"
import {
  decodeRequest,
  makeBase64Image,
  makeUrlImage,
  requireToolName,
  toolNameMap
} from "../shared.js"
import {
  Request,
  type ContentBlock,
  type Message,
  type ToolDefinition
} from "./Schema.js"

type PromptMessage = Prompt.Message

const systemMessages = (
  system: Request["system"]
): ReadonlyArray<Prompt.SystemMessage> =>
  system === undefined
    ? []
    : [
      Prompt.makeMessage("system", {
        content: typeof system === "string"
          ? system
          : system.map((block) => block.text).join("\n")
      })
    ]

const imagePart = (
  block: Extract<ContentBlock, { readonly type: "image" }>,
  parameter: string
): Effect.Effect<Prompt.FilePart, InvalidRequest> =>
  block.source.type === "base64"
    ? makeBase64Image(
      block.source.media_type,
      block.source.data,
      parameter
    )
    : makeUrlImage(block.source.url, parameter)

const toolResultValue = (
  content: unknown
): unknown => content === undefined ? "" : content

const userPart = (
  block: ContentBlock,
  names: ReadonlyMap<string, string>,
  messageIndex: number,
  blockIndex: number
): Effect.Effect<
  | { readonly role: "user"; readonly part: Prompt.UserMessagePart }
  | { readonly role: "tool"; readonly part: Prompt.ToolResultPart },
  InvalidRequest
> => {
  switch (block.type) {
    case "text":
      return Effect.succeed({
        role: "user",
        part: Prompt.makePart("text", { text: block.text })
      })
    case "image":
      return imagePart(block, `messages.${messageIndex}.content.${blockIndex}`).pipe(
        Effect.map((part) => ({ role: "user" as const, part }))
      )
    case "tool_result":
      return requireToolName(names, block.tool_use_id).pipe(
        Effect.map((name) => ({
          role: "tool" as const,
          part: Prompt.makePart("tool-result", {
            id: block.tool_use_id,
            name,
            isFailure: block.is_error ?? false,
            result: toolResultValue(block.content)
          })
        }))
      )
    default:
      return Effect.fail(
        new InvalidRequest({
          message: `Block '${block.type}' is not valid in a user message`
        })
      )
  }
}

type UserChunk =
  | { readonly role: "user"; readonly parts: ReadonlyArray<Prompt.UserMessagePart> }
  | { readonly role: "tool"; readonly parts: ReadonlyArray<Prompt.ToolResultPart> }

const appendUserChunk = (
  chunks: ReadonlyArray<UserChunk>,
  entry:
    | { readonly role: "user"; readonly part: Prompt.UserMessagePart }
    | { readonly role: "tool"; readonly part: Prompt.ToolResultPart }
): ReadonlyArray<UserChunk> => {
  const previous = chunks.at(-1)
  return previous?.role === entry.role
    ? [
      ...chunks.slice(0, -1),
      { role: entry.role, parts: [...previous.parts, entry.part] } as UserChunk
    ]
    : [...chunks, { role: entry.role, parts: [entry.part] } as UserChunk]
}

const chunksToMessages = (
  chunks: ReadonlyArray<UserChunk>
): ReadonlyArray<PromptMessage> =>
  chunks.map((chunk) =>
    chunk.role === "user"
      ? Prompt.makeMessage("user", { content: chunk.parts })
      : Prompt.makeMessage("tool", { content: chunk.parts })
  )

const userMessage = (
  message: Message,
  names: ReadonlyMap<string, string>,
  messageIndex: number
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  typeof message.content === "string"
    ? Effect.succeed([
      Prompt.makeMessage("user", {
        content: [Prompt.makePart("text", { text: message.content })]
      })
    ])
    : Effect.forEach(message.content, (block, blockIndex) =>
      userPart(block, names, messageIndex, blockIndex)
    ).pipe(
      Effect.map((entries) =>
        chunksToMessages(entries.reduce(appendUserChunk, [] as ReadonlyArray<UserChunk>))
      )
    )

const assistantPart = (
  block: ContentBlock
): Effect.Effect<Prompt.AssistantMessagePart, InvalidRequest> => {
  switch (block.type) {
    case "text":
      return Effect.succeed(Prompt.makePart("text", { text: block.text }))
    case "thinking":
      return Effect.succeed(
        Prompt.makePart("reasoning", {
          text: block.thinking,
          options: {
            anthropic: {
              type: "thinking",
              ...(block.signature === undefined ? {} : { signature: block.signature })
            }
          }
        })
      )
    case "redacted_thinking":
      return Effect.succeed(
        Prompt.makePart("reasoning", {
          text: "",
          options: {
            anthropic: {
              type: "redacted_thinking",
              data: block.data
            }
          }
        })
      )
    case "tool_use":
      return Effect.succeed(
        Prompt.makePart("tool-call", {
          id: block.id,
          name: block.name,
          params: block.input,
          providerExecuted: false
        })
      )
    default:
      return Effect.fail(
        new InvalidRequest({
          message: `Block '${block.type}' is not valid in an assistant message`
        })
      )
  }
}

const assistantMessage = (
  message: Message
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> =>
  typeof message.content === "string"
    ? Effect.succeed([
      Prompt.makeMessage("assistant", {
        content: [Prompt.makePart("text", { text: message.content })]
      })
    ])
    : Effect.forEach(message.content, assistantPart).pipe(
      Effect.map((content) => [Prompt.makeMessage("assistant", { content })])
    )

const messageToolEntries = (
  message: Message
): ReadonlyArray<readonly [string, string]> =>
  typeof message.content === "string"
    ? []
    : message.content.flatMap((block) =>
      block.type === "tool_use" ? [[block.id, block.name] as const] : []
    )

const promptMessages = (
  request: Request
): Effect.Effect<ReadonlyArray<PromptMessage>, InvalidRequest> => {
  const names = toolNameMap(request.messages.flatMap(messageToolEntries))
  return Effect.forEach(request.messages, (message, index) =>
    message.role === "user"
      ? userMessage(message, names, index)
      : assistantMessage(message)
  ).pipe(Effect.map((groups) => [...systemMessages(request.system), ...groups.flat()]))
}

const prepareTools = (
  definitions: ReadonlyArray<ToolDefinition>
): Effect.Effect<GenerationCommand["tools"], InvalidRequest> => {
  const names = definitions.map((definition) => definition.name)
  const duplicate = names.find((name, index) => names.indexOf(name) !== index)
  const invalidType = definitions.find(
    (definition) => definition.type !== undefined && definition.type !== "custom"
  )
  return invalidType !== undefined
    ? Effect.fail(
      new InvalidRequest({
        message: `Server tool '${invalidType.type}' is not supported`,
        parameter: "tools"
      })
    )
    : duplicate !== undefined
    ? Effect.fail(
      new InvalidRequest({ message: `Duplicate tool name '${duplicate}'` })
    )
    : Effect.forEach(definitions, (definition) =>
      prepareTool(
        definition.name,
        definition.description,
        definition.input_schema as JsonSchema.JsonSchema
      ).pipe(
        Effect.mapError((error) =>
          new InvalidRequest({
            message: `${definition.name}: ${error.message}`,
            parameter: "tools"
          })
        )
      )
    )
}

const toolChoice = (
  request: Request,
  toolNames: ReadonlyArray<string>
): Effect.Effect<GenerationCommand["toolChoice"], InvalidRequest> => {
  const choice = request.tool_choice
  const mapped: GenerationCommand["toolChoice"] = choice === undefined || choice.type === "auto"
    ? "auto"
    : choice.type === "none"
    ? "none"
    : choice.type === "any"
    ? "required"
    : { tool: choice.name }
  const selected = typeof mapped === "object" && "tool" in mapped
    ? mapped.tool
    : undefined
  return selected !== undefined && !toolNames.includes(selected)
    ? Effect.fail(
      new InvalidRequest({
        message: `tool_choice references unknown tool '${selected}'`,
        parameter: "tool_choice"
      })
    )
    : mapped === "required" && toolNames.length === 0
    ? Effect.fail(
      new InvalidRequest({
        message: "tool_choice requires at least one tool",
        parameter: "tool_choice"
      })
    )
    : Effect.succeed(mapped)
}

const thinking = (
  request: Request
): ThinkingConfig | undefined => {
  const value = request.thinking
  return value === undefined || value.type === "disabled"
    ? value
    : value.type === "adaptive"
    ? {
      type: "adaptive",
      ...(value.display === undefined ? {} : { display: value.display })
    }
    : {
      type: "enabled",
      ...(value.budget_tokens === undefined
        ? {}
        : { budgetTokens: value.budget_tokens }),
      ...(value.display === undefined ? {} : { display: value.display })
    }
}

const ignoredFields = (request: Request): ReadonlyArray<string> => [
  ...(request.metadata === undefined ? [] : ["metadata"]),
  ...(request.temperature === undefined ? [] : ["temperature"]),
  ...(request.top_p === undefined ? [] : ["top_p"]),
  ...(request.top_k === undefined ? [] : ["top_k"]),
  ...(request.service_tier === undefined ? [] : ["service_tier"])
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
    yield* request.max_tokens > 0
      ? Effect.void
      : Effect.fail(
        new InvalidRequest({
          message: "max_tokens must be greater than zero",
          parameter: "max_tokens"
        })
      )
    yield* request.messages.length > 0
      ? Effect.void
      : Effect.fail(
        new InvalidRequest({
          message: "messages must not be empty",
          parameter: "messages"
        })
      )
    const stopSequences = request.stop_sequences ?? []
    yield* stopSequences.some((sequence) => sequence.length === 0)
      ? Effect.fail(
        new InvalidRequest({
          message: "stop_sequences cannot contain an empty string",
          parameter: "stop_sequences"
        })
      )
      : Effect.void
    const tools = yield* prepareTools(request.tools ?? [])
    const choice = yield* toolChoice(request, tools.map((tool) => tool.name))
    const messages = yield* promptMessages(request)
    const mappedThinking = thinking(request)
    return {
      model: request.model,
      prompt: Prompt.fromMessages(messages),
      tools,
      toolChoice: choice,
      settings: {
        protocol: "anthropic",
        maxOutputTokens: request.max_tokens,
        stopSequences,
        ...(mappedThinking === undefined ? {} : { thinking: mappedThinking }),
        ...(request.output_config?.effort === undefined
          ? {}
          : { effort: request.output_config.effort })
      },
      ignoredFields: ignoredFields(request)
    }
  })
