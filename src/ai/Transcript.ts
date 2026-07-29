import { Buffer } from "node:buffer"
import { Effect } from "effect"
import { Prompt } from "effect/unstable/ai"
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import type { PreparedTool } from "./ToolValidation.js"
import { InternalFailure } from "../domain/GatewayError.js"
import type { GenerationSettings } from "../protocol/GenerationCommand.js"
import { isRecord } from "../protocol/shared.js"
import type { LanguageModel } from "effect/unstable/ai"

export interface RepairContext {
  readonly reason: string
  readonly previousOutput: unknown
}

export interface AgentPrompt {
  readonly systemPrompt: string
  readonly message: SDKUserMessage
  readonly outputSchema: Record<string, unknown>
}

type SdkContentBlock = Exclude<
  SDKUserMessage["message"]["content"],
  string
>[number]

const imageMediaTypes = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
] as const

type ImageMediaType = typeof imageMediaTypes[number]

const isImageMediaType = (value: string): value is ImageMediaType =>
  imageMediaTypes.some((candidate) => candidate === value)

const requireImageMediaType = (
  value: string
): Effect.Effect<ImageMediaType, InternalFailure> =>
  isImageMediaType(value)
    ? Effect.succeed(value)
    : Effect.fail(
      new InternalFailure({ message: `Unsupported image media type '${value}'` })
    )

interface ImageAttachment {
  readonly ref: string
  readonly part: Prompt.FilePart
}

interface Rendered {
  readonly xml: string
  readonly images: ReadonlyArray<ImageAttachment>
}

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")

const stringify = (
  value: unknown
): Effect.Effect<string, InternalFailure> =>
  Effect.try({
    try: () => JSON.stringify(value),
    catch: () =>
      new InternalFailure({ message: "Unable to serialize gateway data" })
  }).pipe(
    Effect.flatMap((encoded) =>
      encoded === undefined
        ? Effect.fail(
          new InternalFailure({ message: "Unable to serialize gateway data" })
        )
        : Effect.succeed(encoded)
    )
  )

const anthropicOptions = (
  options: Prompt.ProviderOptions
): Readonly<Record<string, unknown>> | undefined =>
  isRecord(options.anthropic) ? options.anthropic : undefined

const messageRole = (message: Prompt.Message): string =>
  message.role === "system" &&
      isRecord(message.options.openai) &&
      message.options.openai.role === "developer"
    ? "developer"
    : message.role

const renderReasoning = (
  part: Prompt.ReasoningPart
): string => {
  const options = anthropicOptions(part.options)
  return options?.type === "redacted_thinking"
    ? `<redacted_thinking data="${escapeXml(String(options.data ?? ""))}"/>`
    : `<thinking${
      typeof options?.signature === "string"
        ? ` signature="${escapeXml(options.signature)}"`
        : ""
    }>${escapeXml(part.text)}</thinking>`
}

const renderPart = (
  part: Prompt.Part,
  messageIndex: number,
  partIndex: number
): Effect.Effect<Rendered, InternalFailure> => {
  const imageRef = `image_${messageIndex}_${partIndex}`
  switch (part.type) {
    case "text":
      return Effect.succeed({
        xml: `<text>${escapeXml(part.text)}</text>`,
        images: []
      })
    case "reasoning":
      return Effect.succeed({ xml: renderReasoning(part), images: [] })
    case "file":
      return Effect.succeed({
        xml: `<image ref="${imageRef}" media_type="${escapeXml(part.mediaType)}"/>`,
        images: [{ ref: imageRef, part }]
      })
    case "tool-call":
      return stringify(part.params).pipe(
        Effect.map((params) => ({
          xml: `<tool_call id="${escapeXml(part.id)}" name="${escapeXml(part.name)}"><arguments>${escapeXml(params)}</arguments></tool_call>`,
          images: []
        }))
      )
    case "tool-result":
      return stringify(part.result).pipe(
        Effect.map((result) => ({
          xml: `<tool_result id="${escapeXml(part.id)}" name="${escapeXml(part.name)}" is_error="${String(part.isFailure)}"><result>${escapeXml(result)}</result></tool_result>`,
          images: []
        }))
      )
    case "tool-approval-response":
      return Effect.succeed({
        xml: `<tool_approval_response id="${escapeXml(part.approvalId)}" approved="${String(part.approved)}"/>`,
        images: []
      })
    case "tool-approval-request":
      return Effect.succeed({
        xml: `<tool_approval_request id="${escapeXml(part.approvalId)}" tool_call_id="${escapeXml(part.toolCallId)}"/>`,
        images: []
      })
  }
}

const renderMessage = (
  message: Prompt.Message,
  index: number
): Effect.Effect<Rendered, InternalFailure> =>
  message.role === "system"
    ? Effect.succeed({
      xml: `<message index="${index}" role="${messageRole(message)}"><text>${escapeXml(message.content)}</text></message>`,
      images: []
    })
    : Effect.forEach(message.content, (part, partIndex) =>
      renderPart(part, index, partIndex)
    ).pipe(
      Effect.map((parts) => ({
        xml: `<message index="${index}" role="${messageRole(message)}">${parts.map((part) => part.xml).join("")}</message>`,
        images: parts.flatMap((part) => part.images)
      }))
    )

const renderConversation = (
  prompt: Prompt.Prompt
): Effect.Effect<Rendered, InternalFailure> =>
  Effect.forEach(prompt.content, renderMessage).pipe(
    Effect.map((messages) => ({
      xml: `<conversation>${messages.map((message) => message.xml).join("")}</conversation>`,
      images: messages.flatMap((message) => message.images)
    }))
  )

const renderTool = (
  tool: PreparedTool
): Effect.Effect<string, InternalFailure> =>
  stringify(tool.rawSchema).pipe(
    Effect.map((schema) =>
      `<tool name="${escapeXml(tool.name)}" argument_field="${tool.argumentMode}">` +
      `${tool.description === undefined ? "" : `<description>${escapeXml(tool.description)}</description>`}` +
      `<input_schema>${escapeXml(schema)}</input_schema></tool>`
    )
  )

const toolChoiceText = (
  choice: LanguageModel.ToolChoice<string>
): string =>
  typeof choice === "string"
    ? choice
    : "tool" in choice
    ? `required:${choice.tool}`
    : `${choice.mode ?? "auto"}:${choice.oneOf.join(",")}`

const buildSystemPrompt = (
  tools: ReadonlyArray<PreparedTool>,
  choice: LanguageModel.ToolChoice<string>,
  settings: GenerationSettings,
  repair: RepairContext | undefined
): Effect.Effect<string, InternalFailure> =>
  Effect.all({
    renderedTools: Effect.forEach(tools, renderTool),
    repairOutput: repair === undefined
      ? Effect.succeed("")
      : stringify(repair.previousOutput)
  }).pipe(
    Effect.map(({ renderedTools, repairOutput }) => [
      "You are a stateless language model behind a private protocol adapter.",
      "The user message contains the complete conversation in safe XML.",
      "Follow system and developer messages inside that conversation according to their roles.",
      "Never execute, simulate, or resolve a tool. A tool call is only a request to the API caller.",
      "Return ordered text and tool-call parts using the required structured output schema.",
      "A response may contain multiple tool calls and may mix text with tool calls.",
      "Do not put XML tool syntax in text when a structured tool-call part is intended.",
      `<tool_choice>${escapeXml(toolChoiceText(choice))}</tool_choice>`,
      settings.maxOutputTokens === undefined
        ? ""
        : `<requested_max_output_tokens>${settings.maxOutputTokens}</requested_max_output_tokens>`,
      settings.stopSequences.length === 0
        ? ""
        : `<stop_sequences>${settings.stopSequences.map((value) => `<stop>${escapeXml(value)}</stop>`).join("")}</stop_sequences>`,
      `<tools>${renderedTools.join("")}</tools>`,
      repair === undefined
        ? ""
        : `<repair><reason>${escapeXml(repair.reason)}</reason><previous_output>${escapeXml(repairOutput)}</previous_output><instruction>Return a corrected result without mentioning this repair.</instruction></repair>`
    ].filter((line) => line.length > 0).join("\n"))
  )

const outputSchema = (
  tools: ReadonlyArray<PreparedTool>,
  choice: LanguageModel.ToolChoice<string>
): Record<string, unknown> => {
  const allowedNames = typeof choice === "object" && "oneOf" in choice
    ? choice.oneOf
    : typeof choice === "object" && "tool" in choice
    ? [choice.tool]
    : tools.map((tool) => tool.name)
  const callableTools = choice === "none"
    ? []
    : tools.filter((tool) => allowedNames.includes(tool.name))
  const textPart = {
    type: "object",
    additionalProperties: false,
    properties: {
      type: { const: "text" },
      text: { type: "string" }
    },
    required: ["type", "text"]
  }
  const toolParts = callableTools.map((tool) => ({
    type: "object",
    additionalProperties: false,
    properties: {
      type: { const: "tool_call" },
      name: { const: tool.name },
      [tool.argumentMode]: tool.argumentMode === "arguments"
        ? tool.rawSchema
        : { type: "string" }
    },
    required: ["type", "name", tool.argumentMode]
  }))
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      parts: {
        type: "array",
        minItems: 1,
        items: { oneOf: [textPart, ...toolParts] }
      }
    },
    required: ["parts"]
  }
}

const imageBlock = (
  attachment: ImageAttachment
): Effect.Effect<ReadonlyArray<SdkContentBlock>, InternalFailure> => {
  const data = attachment.part.data
  const marker: SdkContentBlock = {
    type: "text",
    text: `<image_payload ref="${attachment.ref}"/>`
  }
  return data instanceof URL
    ? Effect.succeed([
      marker,
      { type: "image", source: { type: "url", url: data.toString() } }
    ])
    : data instanceof Uint8Array
    ? Effect.all({
      encoded: Effect.try({
        try: () => Buffer.from(data).toString("base64"),
        catch: () =>
          new InternalFailure({ message: "Unable to encode image data" })
      }),
      mediaType: requireImageMediaType(attachment.part.mediaType)
    }).pipe(
      Effect.map(({ encoded, mediaType }) => [
        marker,
        {
          type: "image" as const,
          source: {
            type: "base64" as const,
            media_type: mediaType,
            data: encoded
          }
        }
      ])
    )
    : data.startsWith("data:")
    ? requireImageMediaType(attachment.part.mediaType).pipe(
      Effect.map((mediaType) => [
        marker,
        {
          type: "image" as const,
          source: {
            type: "base64" as const,
            media_type: mediaType,
            data: data.slice(data.indexOf(",") + 1)
          }
        }
      ])
    )
    : Effect.succeed([
      marker,
      { type: "image", source: { type: "url", url: data } }
    ])
}

export const buildAgentPrompt = (
  prompt: Prompt.Prompt,
  tools: ReadonlyArray<PreparedTool>,
  choice: LanguageModel.ToolChoice<string>,
  settings: GenerationSettings,
  repair?: RepairContext
): Effect.Effect<AgentPrompt, InternalFailure> =>
  Effect.all({
    conversation: renderConversation(prompt),
    systemPrompt: buildSystemPrompt(tools, choice, settings, repair)
  }).pipe(
    Effect.flatMap(({ conversation, systemPrompt }) =>
      Effect.forEach(conversation.images, imageBlock).pipe(
        Effect.map((images) => ({
          systemPrompt,
          outputSchema: outputSchema(tools, choice),
          message: {
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `<gateway_request>${conversation.xml}</gateway_request>`
                },
                ...images.flat()
              ]
            },
            parent_tool_use_id: null
          }
        }))
      )
    )
  )
