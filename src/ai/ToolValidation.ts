import { Ajv, type ValidateFunction } from "ajv"
import {
  Data,
  Effect,
  JsonSchema,
  Schema,
  SchemaRepresentation
} from "effect"
import { Tool } from "effect/unstable/ai"

export type ToolArgumentMode = "arguments" | "arguments_json"

export class ToolSchemaError extends Data.TaggedError("ToolSchemaError")<{
  readonly message: string
}> {}

export class ToolArgumentsError extends Data.TaggedError("ToolArgumentsError")<{
  readonly toolName: string
  readonly message: string
}> {}

export interface PreparedTool {
  readonly name: string
  readonly description?: string
  readonly rawSchema: JsonSchema.JsonSchema
  readonly argumentMode: ToolArgumentMode
  readonly tool: Tool.Any
  readonly validate: (
    input: unknown
  ) => Effect.Effect<unknown, ToolArgumentsError>
}

const supportedKeywords = new Set([
  "$schema",
  "additionalProperties",
  "anyOf",
  "const",
  "default",
  "description",
  "enum",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "items",
  "maxItems",
  "maxLength",
  "maxProperties",
  "maximum",
  "minItems",
  "minLength",
  "minProperties",
  "minimum",
  "multipleOf",
  "oneOf",
  "pattern",
  "properties",
  "required",
  "title",
  "type",
  "uniqueItems"
])

const isRecord = (input: unknown): input is Readonly<Record<string, unknown>> =>
  typeof input === "object" && input !== null && !Array.isArray(input)

const schemaChildren = (
  schema: Readonly<Record<string, unknown>>
): ReadonlyArray<unknown> => [
  ...(isRecord(schema.properties) ? Object.values(schema.properties) : []),
  ...(Array.isArray(schema.anyOf) ? schema.anyOf : []),
  ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
  ...(Array.isArray(schema.items) ? schema.items : schema.items === undefined ? [] : [schema.items]),
  ...(isRecord(schema.additionalProperties) ? [schema.additionalProperties] : [])
]

const requiresAjv = (schema: unknown): boolean =>
  Array.isArray(schema)
    ? schema.some(requiresAjv)
    : isRecord(schema)
    ? Object.keys(schema).some((key) => !supportedKeywords.has(key)) ||
      schemaChildren(schema).some(requiresAjv)
    : false

const makeEffectValidator = (
  name: string,
  schema: Schema.Top
): PreparedTool["validate"] => {
  const decode = Schema.decodeUnknownEffect(
    schema as Schema.Codec<unknown, unknown, never, never>
  )
  return (input) =>
    decode(input).pipe(
      Effect.as(input),
      Effect.mapError(() =>
        new ToolArgumentsError({
          toolName: name,
          message: `Tool '${name}' arguments do not match its schema`
        })
      )
    )
}

const makeAjv = (
  rawSchema: JsonSchema.JsonSchema
): Effect.Effect<ValidateFunction, ToolSchemaError> =>
  Effect.try({
    try: () =>
      new Ajv({
        allErrors: true,
        strict: false,
        validateFormats: false
      }).compile(rawSchema),
    catch: () => new ToolSchemaError({ message: "Invalid tool JSON Schema" })
  })

const makeAjvValidator = (
  name: string,
  validator: ValidateFunction
): PreparedTool["validate"] => (input) =>
  Effect.try({
    try: () => validator(input),
    catch: () =>
      new ToolArgumentsError({
        toolName: name,
        message: `Tool '${name}' arguments do not match its schema`
      })
  }).pipe(
    Effect.flatMap((valid) =>
      valid
        ? Effect.succeed(input)
        : Effect.fail(
          new ToolArgumentsError({
            toolName: name,
            message: `Tool '${name}' arguments do not match its schema`
          })
        )
    )
  )

const makeDynamicTool = (
  name: string,
  description: string | undefined,
  parameters: Schema.Constraint | JsonSchema.JsonSchema
): Tool.Any =>
  Tool.dynamic(name, {
    ...(description === undefined ? {} : { description }),
    parameters,
    success: Schema.Unknown
  })

const prepareWithAjv = (
  name: string,
  description: string | undefined,
  rawSchema: JsonSchema.JsonSchema
): Effect.Effect<PreparedTool, ToolSchemaError> =>
  makeAjv(rawSchema).pipe(
    Effect.map((validator) => ({
      name,
      ...(description === undefined ? {} : { description }),
      rawSchema,
      argumentMode: "arguments_json" as const,
      tool: makeDynamicTool(name, description, rawSchema),
      validate: makeAjvValidator(name, validator)
    }))
  )

const importEffectSchema = (
  rawSchema: JsonSchema.JsonSchema
): Effect.Effect<Schema.Top, ToolSchemaError> =>
  Effect.try({
    try: () =>
      SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft07(rawSchema)
      ),
    catch: () => new ToolSchemaError({ message: "Unsupported tool JSON Schema" })
  })

export const prepareTool = (
  name: string,
  description: string | undefined,
  rawSchema: JsonSchema.JsonSchema
): Effect.Effect<PreparedTool, ToolSchemaError> =>
  requiresAjv(rawSchema)
    ? prepareWithAjv(name, description, rawSchema)
    : importEffectSchema(rawSchema).pipe(
      Effect.map((schema) => ({
        name,
        ...(description === undefined ? {} : { description }),
        rawSchema,
        argumentMode: "arguments" as const,
        tool: makeDynamicTool(name, description, schema),
        validate: makeEffectValidator(name, schema)
      })),
      Effect.catch(() => prepareWithAjv(name, description, rawSchema))
    )
