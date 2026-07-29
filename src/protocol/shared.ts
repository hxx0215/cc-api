import { Data, Effect, Schema } from "effect"
import { Prompt } from "effect/unstable/ai"
import { InvalidRequest } from "../domain/GatewayError.js"

export const JsonObject = Schema.Record(Schema.String, Schema.Json)

export const isRecord = (
  input: unknown
): input is Readonly<Record<string, unknown>> =>
  typeof input === "object" && input !== null && !Array.isArray(input)

export const decodeRequest = <A, I>(
  schema: Schema.Codec<A, I, never, never>,
  input: unknown
): Effect.Effect<A, InvalidRequest> =>
  Schema.decodeUnknownEffect(schema)(input, { errors: "all" }).pipe(
    Effect.mapError((error) =>
      new InvalidRequest({ message: error.message })
    )
  )

export const parseJson = (
  text: string,
  parameter: string
): Effect.Effect<Schema.Json, InvalidRequest> =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () =>
      new InvalidRequest({
        message: `${parameter} must contain valid JSON`,
        parameter
      })
  }).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
        Effect.mapError(() =>
          new InvalidRequest({
            message: `${parameter} must contain a JSON value`,
            parameter
          })
        )
      )
    )
  )

export const makeUrlImage = (
  url: string,
  parameter: string
): Effect.Effect<Prompt.FilePart, InvalidRequest> =>
  Effect.try({
    try: () => new URL(url),
    catch: () =>
      new InvalidRequest({
        message: `${parameter} must be an HTTP(S) URL or a data URL`,
        parameter
      })
  }).pipe(
    Effect.flatMap((parsed) =>
      parsed.protocol === "http:" || parsed.protocol === "https:"
        ? Effect.succeed(
          Prompt.makePart("file", {
            mediaType: "image/*",
            data: url
          })
        )
        : Effect.fail(
          new InvalidRequest({
            message: `${parameter} must be an HTTP(S) URL or a data URL`,
            parameter
          })
        )
    )
  )

const DataImage = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/

const imageMediaTypes = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
] as const

const supportsImageMediaType = (value: string): boolean =>
  imageMediaTypes.some((candidate) => candidate === value)

export const makeDataImage = (
  dataUrl: string,
  parameter: string
): Effect.Effect<Prompt.FilePart, InvalidRequest> => {
  const match = DataImage.exec(dataUrl)
  return match === null ||
      match[1] === undefined ||
      !supportsImageMediaType(match[1])
    ? Effect.fail(
      new InvalidRequest({
        message: `${parameter} must be a base64 image data URL`,
        parameter
      })
    )
    : Effect.succeed(
      Prompt.makePart("file", {
        mediaType: match[1],
        data: dataUrl
      })
    )
}

export const makeBase64Image = (
  mediaType: string,
  data: string,
  parameter: string
): Effect.Effect<Prompt.FilePart, InvalidRequest> =>
  supportsImageMediaType(mediaType)
    ? Effect.succeed(
      Prompt.makePart("file", {
        mediaType,
        data: `data:${mediaType};base64,${data}`
      })
    )
    : Effect.fail(
      new InvalidRequest({
        message: `${parameter} has an unsupported image media type`,
        parameter
      })
    )

export class MissingToolCall extends Data.TaggedError("MissingToolCall")<{
  readonly id: string
}> {}

export const toolNameMap = (
  entries: ReadonlyArray<readonly [string, string]>
): ReadonlyMap<string, string> => new Map(entries)

export const requireToolName = (
  names: ReadonlyMap<string, string>,
  id: string
): Effect.Effect<string, InvalidRequest> => {
  const name = names.get(id)
  return name === undefined
    ? Effect.fail(
      new InvalidRequest({
        message: `Tool result '${id}' has no matching tool call`
      })
    )
    : Effect.succeed(name)
}
