import { Clock, Effect } from "effect"
import type { Response } from "effect/unstable/ai"
import { InternalFailure } from "../../domain/GatewayError.js"
import type { GenerationCommand } from "../GenerationCommand.js"
import {
  finishPart,
  responseMetadata,
  visibleParts,
  type GatewayResponse
} from "../ResponseParts.js"

type OutputEntry =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool"; readonly part: Response.ToolCallPart<string, unknown> }

interface OutputGroup {
  readonly type: "text" | "tool"
  readonly entries: ReadonlyArray<OutputEntry>
}

const stringify = (
  value: unknown
): Effect.Effect<string, InternalFailure> =>
  Effect.try({
    try: () => JSON.stringify(value),
    catch: () =>
      new InternalFailure({ message: "Unable to serialize function arguments" })
  }).pipe(
    Effect.flatMap((encoded) =>
      encoded === undefined
        ? Effect.fail(
          new InternalFailure({ message: "Unable to serialize function arguments" })
        )
        : Effect.succeed(encoded)
    )
  )

const appendGroup = (
  groups: ReadonlyArray<OutputGroup>,
  entry: OutputEntry
): ReadonlyArray<OutputGroup> => {
  const type = entry.type === "text" ? "text" : "tool"
  const previous = groups.at(-1)
  return type === "text" && previous?.type === "text"
    ? [
      ...groups.slice(0, -1),
      { type: "text", entries: [...previous.entries, entry] }
    ]
    : [...groups, { type, entries: [entry] }]
}

const outputGroups = (
  response: GatewayResponse
): ReadonlyArray<OutputGroup> =>
  visibleParts(response)
    .filter((part) => part.type !== "reasoning")
    .map((part): OutputEntry =>
      part.type === "text"
        ? { type: "text", text: part.text }
        : { type: "tool", part }
    )
    .reduce(appendGroup, [])

const encodeGroup = (
  group: OutputGroup,
  responseId: string,
  index: number
): Effect.Effect<ReadonlyArray<Readonly<Record<string, unknown>>>, InternalFailure> =>
  group.type === "text"
    ? Effect.succeed([
      {
        id: `msg_${responseId}_${index}`,
        type: "message",
        status: "completed",
        role: "assistant",
        content: group.entries.map((entry) => ({
          type: "output_text",
          text: entry.type === "text" ? entry.text : "",
          annotations: [],
          logprobs: []
        }))
      }
    ])
    : Effect.forEach(group.entries, (entry, entryIndex) =>
      entry.type === "tool"
        ? stringify(entry.part.params).pipe(
          Effect.map((argumentsValue) => ({
            id: `fc_${responseId}_${index}_${entryIndex}`,
            type: "function_call",
            status: "completed",
            call_id: entry.part.id,
            name: entry.part.name,
            arguments: argumentsValue
          }))
        )
        : Effect.succeed({})
    )

const reasoningOutput = (
  response: GatewayResponse,
  responseId: string
): ReadonlyArray<Readonly<Record<string, unknown>>> => {
  const summaries = visibleParts(response).flatMap((part) =>
    part.type === "reasoning" && part.text.length > 0
      ? [{ type: "summary_text", text: part.text }]
      : []
  )
  return summaries.length === 0
    ? []
    : [{
      id: `rs_${responseId}`,
      type: "reasoning",
      summary: summaries
    }]
}

const encodedToolChoice = (
  command: GenerationCommand
): unknown =>
  typeof command.toolChoice === "string"
    ? command.toolChoice
    : "tool" in command.toolChoice
    ? { type: "function", name: command.toolChoice.tool }
    : "auto"

export const encode = (
  response: GatewayResponse,
  command: GenerationCommand
): Effect.Effect<Readonly<Record<string, unknown>>, InternalFailure> =>
  Effect.gen(function*() {
    const createdAt = Math.floor((yield* Clock.currentTimeMillis) / 1_000)
    const responseId = responseMetadata(response)?.id ?? "resp_unknown"
    const finish = finishPart(response)
    const groups = yield* Effect.forEach(
      outputGroups(response),
      (group, index) => encodeGroup(group, responseId, index)
    )
    const input = finish?.usage.inputTokens
    const output = finish?.usage.outputTokens
    const incomplete = finish?.reason === "length"
    return {
      id: responseId,
      object: "response",
      created_at: createdAt,
      status: incomplete ? "incomplete" : "completed",
      background: false,
      error: null,
      incomplete_details: incomplete ? { reason: "max_output_tokens" } : null,
      instructions: null,
      max_output_tokens: command.settings.maxOutputTokens ?? null,
      model: command.model,
      output: [
        ...reasoningOutput(response, responseId),
        ...groups.flat()
      ],
      parallel_tool_calls: true,
      previous_response_id: null,
      reasoning: command.settings.thinking === undefined
        ? null
        : { effort: command.settings.effort ?? null, summary: "auto" },
      store: false,
      temperature: null,
      text: { format: { type: "text" } },
      tool_choice: encodedToolChoice(command),
      tools: command.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        parameters: tool.rawSchema,
        strict: false
      })),
      top_p: null,
      truncation: "disabled",
      usage: {
        input_tokens: input?.total ?? 0,
        input_tokens_details: {
          cached_tokens: input?.cacheRead ?? 0
        },
        output_tokens: output?.total ?? 0,
        output_tokens_details: {
          reasoning_tokens: output?.reasoning ?? 0
        },
        total_tokens: (input?.total ?? 0) + (output?.total ?? 0)
      }
    }
  })
