import { Schema } from "effect"
import { JsonObject } from "../shared.js"

export const TextBlock = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String
})

export const ImageSource = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("base64"),
    media_type: Schema.NonEmptyString,
    data: Schema.NonEmptyString
  }),
  Schema.Struct({
    type: Schema.Literal("url"),
    url: Schema.NonEmptyString
  })
])

export const ImageBlock = Schema.Struct({
  type: Schema.Literal("image"),
  source: ImageSource
})

export const ToolUseBlock = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  input: Schema.Unknown
})

export const ToolResultBlock = Schema.Struct({
  type: Schema.Literal("tool_result"),
  tool_use_id: Schema.NonEmptyString,
  content: Schema.optional(Schema.Unknown),
  is_error: Schema.optional(Schema.Boolean)
})

export const ThinkingBlock = Schema.Struct({
  type: Schema.Literal("thinking"),
  thinking: Schema.String,
  signature: Schema.optional(Schema.String)
})

export const RedactedThinkingBlock = Schema.Struct({
  type: Schema.Literal("redacted_thinking"),
  data: Schema.String
})

export const ContentBlock = Schema.Union([
  TextBlock,
  ImageBlock,
  ToolUseBlock,
  ToolResultBlock,
  ThinkingBlock,
  RedactedThinkingBlock
])

export const Message = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.Union([Schema.String, Schema.Array(ContentBlock)])
})

export const ToolDefinition = Schema.Struct({
  type: Schema.optional(Schema.String),
  name: Schema.NonEmptyString,
  description: Schema.optional(Schema.String),
  input_schema: JsonObject
})

export const ToolChoice = Schema.Union([
  Schema.Struct({ type: Schema.Literal("auto") }),
  Schema.Struct({ type: Schema.Literal("none") }),
  Schema.Struct({ type: Schema.Literal("any") }),
  Schema.Struct({
    type: Schema.Literal("tool"),
    name: Schema.NonEmptyString
  })
])

export const Thinking = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("adaptive"),
    display: Schema.optional(Schema.Literals(["summarized", "omitted"]))
  }),
  Schema.Struct({
    type: Schema.Literal("enabled"),
    budget_tokens: Schema.optional(Schema.Int),
    display: Schema.optional(Schema.Literals(["summarized", "omitted"]))
  }),
  Schema.Struct({ type: Schema.Literal("disabled") })
])

export const System = Schema.Union([
  Schema.String,
  Schema.Array(TextBlock)
])

export const Request = Schema.Struct({
  model: Schema.NonEmptyString,
  max_tokens: Schema.Int,
  messages: Schema.Array(Message),
  system: Schema.optional(System),
  tools: Schema.optional(Schema.Array(ToolDefinition)),
  tool_choice: Schema.optional(ToolChoice),
  stop_sequences: Schema.optional(Schema.Array(Schema.String)),
  stream: Schema.optional(Schema.Boolean),
  thinking: Schema.optional(Thinking),
  output_config: Schema.optional(
    Schema.Struct({
      effort: Schema.optional(
        Schema.Literals(["low", "medium", "high", "xhigh", "max"])
      )
    })
  ),
  metadata: Schema.optional(Schema.Unknown),
  temperature: Schema.optional(Schema.Number),
  top_p: Schema.optional(Schema.Number),
  top_k: Schema.optional(Schema.Number),
  service_tier: Schema.optional(Schema.String)
})

export type Request = typeof Request.Type
export type Message = typeof Message.Type
export type ContentBlock = typeof ContentBlock.Type
export type ToolDefinition = typeof ToolDefinition.Type
