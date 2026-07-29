import type { Response } from "effect/unstable/ai"
import type { GenerationCommand } from "../GenerationCommand.js"
import {
  finishMetadata,
  finishPart,
  responseMetadata,
  visibleParts,
  type GatewayResponse
} from "../ResponseParts.js"
import { isRecord } from "../shared.js"

const reasoningBlock = (
  part: Response.ReasoningPart
): Readonly<Record<string, unknown>> => {
  const metadata = isRecord(part.metadata.anthropic)
    ? part.metadata.anthropic
    : undefined
  return metadata?.type === "redacted_thinking"
    ? {
      type: "redacted_thinking",
      data: typeof metadata.data === "string" ? metadata.data : ""
    }
    : {
      type: "thinking",
      thinking: part.text,
      signature: typeof metadata?.signature === "string" ? metadata.signature : ""
    }
}

const contentBlock = (
  part: ReturnType<typeof visibleParts>[number]
): Readonly<Record<string, unknown>> =>
  part.type === "text"
    ? { type: "text", text: part.text }
    : part.type === "reasoning"
    ? reasoningBlock(part)
    : {
      type: "tool_use",
      id: part.id,
      name: part.name,
      input: part.params
    }

const stopReason = (
  response: GatewayResponse
): string => {
  const finish = finishPart(response)
  const metadata = finishMetadata(response)
  return finish?.reason === "tool-calls"
    ? "tool_use"
    : finish?.reason === "length"
    ? "max_tokens"
    : finish?.reason === "pause"
    ? "pause_turn"
    : typeof metadata?.stop_sequence === "string"
    ? "stop_sequence"
    : "end_turn"
}

export const encode = (
  response: GatewayResponse,
  command: GenerationCommand
): Readonly<Record<string, unknown>> => {
  const metadata = responseMetadata(response)
  const finish = finishPart(response)
  const input = finish?.usage.inputTokens
  const output = finish?.usage.outputTokens
  const stop = finishMetadata(response)?.stop_sequence
  return {
    id: metadata?.id ?? "msg_unknown",
    type: "message",
    role: "assistant",
    model: command.model,
    content: visibleParts(response).map(contentBlock),
    stop_reason: stopReason(response),
    stop_sequence: typeof stop === "string" ? stop : null,
    usage: {
      input_tokens: input?.uncached ?? input?.total ?? 0,
      output_tokens: output?.total ?? 0,
      cache_creation_input_tokens: input?.cacheWrite ?? 0,
      cache_read_input_tokens: input?.cacheRead ?? 0
    }
  }
}
