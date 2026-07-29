import { Schema } from "effect"
import { JsonObject } from "../shared.js"

export const MessageItem = Schema.Struct({
  type: Schema.optional(Schema.Literal("message")),
  role: Schema.Literals(["user", "assistant", "system", "developer"]),
  content: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])
})

export const TextPart = Schema.Struct({
  type: Schema.Literals(["input_text", "output_text", "text"]),
  text: Schema.String
})

export const RefusalPart = Schema.Struct({
  type: Schema.Literal("refusal"),
  refusal: Schema.String
})

export const ImagePart = Schema.Struct({
  type: Schema.Literal("input_image"),
  image_url: Schema.optional(Schema.String),
  file_id: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String)
})

export const ContentPart = Schema.Union([TextPart, RefusalPart, ImagePart])

export const FunctionCallItem = Schema.Struct({
  type: Schema.Literal("function_call"),
  call_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.String
})

export const FunctionCallOutputItem = Schema.Struct({
  type: Schema.Literal("function_call_output"),
  call_id: Schema.NonEmptyString,
  output: Schema.Unknown
})

export const ReasoningItem = Schema.Struct({
  type: Schema.Literal("reasoning"),
  summary: Schema.optional(
    Schema.Array(
      Schema.Struct({
        type: Schema.Literal("summary_text"),
        text: Schema.String
      })
    )
  )
})

export const FunctionTool = Schema.Struct({
  type: Schema.Literal("function"),
  name: Schema.optional(Schema.NonEmptyString),
  description: Schema.optional(Schema.String),
  parameters: Schema.optional(JsonObject),
  strict: Schema.optional(Schema.Boolean),
  function: Schema.optional(
    Schema.Struct({
      name: Schema.NonEmptyString,
      description: Schema.optional(Schema.String),
      parameters: Schema.optional(JsonObject),
      strict: Schema.optional(Schema.Boolean)
    })
  )
})

export const ToolChoice = Schema.Union([
  Schema.Literals(["auto", "none", "required"]),
  Schema.Struct({
    type: Schema.Literal("function"),
    name: Schema.NonEmptyString
  })
])

export const Reasoning = Schema.Struct({
  effort: Schema.optional(
    Schema.Literals(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
  ),
  summary: Schema.optional(
    Schema.Literals(["auto", "concise", "detailed", "none"])
  )
})

export const Request = Schema.Struct({
  model: Schema.NonEmptyString,
  input: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]),
  instructions: Schema.optional(Schema.NullOr(Schema.String)),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
  tool_choice: Schema.optional(ToolChoice),
  stream: Schema.optional(Schema.Boolean),
  background: Schema.optional(Schema.Boolean),
  previous_response_id: Schema.optional(Schema.NullOr(Schema.String)),
  conversation: Schema.optional(Schema.Unknown),
  store: Schema.optional(Schema.Boolean),
  reasoning: Schema.optional(Reasoning),
  max_output_tokens: Schema.optional(Schema.Int),
  temperature: Schema.optional(Schema.Number),
  top_p: Schema.optional(Schema.Number),
  truncation: Schema.optional(Schema.String),
  parallel_tool_calls: Schema.optional(Schema.Boolean),
  service_tier: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Unknown),
  text: Schema.optional(Schema.Unknown)
})

export type Request = typeof Request.Type
export type MessageItem = typeof MessageItem.Type
export type ContentPart = typeof ContentPart.Type
export type FunctionTool = typeof FunctionTool.Type
