import { Data, Effect, Schema } from "effect"
import type { LanguageModel } from "effect/unstable/ai"
import type { PreparedTool } from "./ToolValidation.js"

const TextPart = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String
})

const ToolCallPart = Schema.Struct({
  type: Schema.Literal("tool_call"),
  name: Schema.NonEmptyString,
  arguments: Schema.optional(Schema.Unknown),
  arguments_json: Schema.optional(Schema.String)
})

const Output = Schema.Struct({
  parts: Schema.Array(Schema.Union([TextPart, ToolCallPart]))
})

type Output = typeof Output.Type

export type ValidatedPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_call"; readonly name: string; readonly arguments: unknown }

export class StructuredOutputError extends Data.TaggedError("StructuredOutputError")<{
  readonly message: string
}> {}

const parseArgumentsJson = (
  toolName: string,
  value: string | undefined
): Effect.Effect<unknown, StructuredOutputError> =>
  value === undefined
    ? Effect.fail(
      new StructuredOutputError({
        message: `Tool '${toolName}' requires arguments_json`
      })
    )
    : Effect.try({
      try: () => JSON.parse(value) as unknown,
      catch: () =>
        new StructuredOutputError({
          message: `Tool '${toolName}' returned invalid arguments_json`
        })
    })

const validateToolPart = (
  part: Extract<Output["parts"][number], { readonly type: "tool_call" }>,
  tools: ReadonlyArray<PreparedTool>
): Effect.Effect<ValidatedPart, StructuredOutputError> => {
  const tool = tools.find((candidate) => candidate.name === part.name)
  return tool === undefined
    ? Effect.fail(
      new StructuredOutputError({
        message: `Unknown tool '${part.name}'`
      })
    )
    : (tool.argumentMode === "arguments"
      ? part.arguments === undefined
        ? Effect.fail(
          new StructuredOutputError({
            message: `Tool '${part.name}' requires arguments`
          })
        )
        : Effect.succeed(part.arguments)
      : parseArgumentsJson(part.name, part.arguments_json)).pipe(
      Effect.flatMap(tool.validate),
      Effect.mapError(() =>
        new StructuredOutputError({
          message: `Tool '${part.name}' returned arguments that do not match its schema`
        })
      ),
      Effect.map((argumentsValue) => ({
        type: "tool_call" as const,
        name: part.name,
        arguments: argumentsValue
      }))
    )
}

const choiceAllows = (
  choice: LanguageModel.ToolChoice<string>,
  name: string
): boolean =>
  choice === "none"
    ? false
    : typeof choice === "string"
    ? true
    : "tool" in choice
    ? choice.tool === name
    : choice.oneOf.includes(name)

const validateChoice = (
  parts: ReadonlyArray<ValidatedPart>,
  choice: LanguageModel.ToolChoice<string>
): Effect.Effect<ReadonlyArray<ValidatedPart>, StructuredOutputError> => {
  const calls = parts.filter((part) => part.type === "tool_call")
  const disallowed = calls.find((part) => !choiceAllows(choice, part.name))
  const requiresCall = choice === "required" ||
    typeof choice === "object" &&
      ("tool" in choice || choice.mode === "required")
  return disallowed !== undefined
    ? Effect.fail(
      new StructuredOutputError({
        message: `Tool '${disallowed.name}' is disallowed by tool_choice`
      })
    )
    : requiresCall && calls.length === 0
    ? Effect.fail(
      new StructuredOutputError({ message: "tool_choice requires a tool call" })
    )
    : Effect.succeed(parts)
}

export const validateStructuredOutput = (
  input: unknown,
  tools: ReadonlyArray<PreparedTool>,
  choice: LanguageModel.ToolChoice<string>
): Effect.Effect<ReadonlyArray<ValidatedPart>, StructuredOutputError> =>
  Schema.decodeUnknownEffect(Output)(input, { errors: "all" }).pipe(
    Effect.mapError(() =>
      new StructuredOutputError({ message: "Structured output has an invalid shape" })
    ),
    Effect.flatMap((output) =>
      output.parts.length === 0
        ? Effect.fail(
          new StructuredOutputError({ message: "Structured output parts cannot be empty" })
        )
        : Effect.forEach(output.parts, (part): Effect.Effect<ValidatedPart, StructuredOutputError> =>
          part.type === "text"
            ? Effect.succeed(part)
            : validateToolPart(part, tools)
        )
    ),
    Effect.flatMap((parts) => validateChoice(parts, choice))
  )
