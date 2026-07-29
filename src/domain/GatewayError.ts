import { Data } from "effect"

export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{
  readonly message: string
  readonly parameter?: string
}> {}

export class Unauthorized extends Data.TaggedError("Unauthorized")<{
  readonly message: string
}> {}

export class ModelNotFound extends Data.TaggedError("ModelNotFound")<{
  readonly model: string
}> {}

export class QueueFull extends Data.TaggedError("QueueFull")<{
  readonly message: string
}> {}

export class QueueTimeout extends Data.TaggedError("QueueTimeout")<{
  readonly message: string
}> {}

export class RequestTimeout extends Data.TaggedError("RequestTimeout")<{
  readonly message: string
}> {}

export class UpstreamInvalidResponse extends Data.TaggedError("UpstreamInvalidResponse")<{
  readonly message: string
}> {}

export type UpstreamFailureKind =
  | "authentication"
  | "billing"
  | "invalid_request"
  | "model_not_found"
  | "overloaded"
  | "rate_limit"
  | "transport"
  | "unknown"

export class UpstreamFailure extends Data.TaggedError("UpstreamFailure")<{
  readonly kind: UpstreamFailureKind
  readonly message: string
  readonly model?: string
}> {}

export class InternalFailure extends Data.TaggedError("InternalFailure")<{
  readonly message: string
}> {}

export type GatewayError =
  | InvalidRequest
  | Unauthorized
  | ModelNotFound
  | QueueFull
  | QueueTimeout
  | RequestTimeout
  | UpstreamInvalidResponse
  | UpstreamFailure
  | InternalFailure

export const statusCode = (error: GatewayError): number => {
  switch (error._tag) {
    case "InvalidRequest":
      return 400
    case "Unauthorized":
      return 401
    case "ModelNotFound":
      return 404
    case "RequestTimeout":
      return 408
    case "QueueFull":
    case "QueueTimeout":
      return 429
    case "UpstreamInvalidResponse":
      return 502
    case "UpstreamFailure":
      return error.kind === "model_not_found"
        ? 404
        : error.kind === "invalid_request"
        ? 400
        : error.kind === "rate_limit" || error.kind === "overloaded"
        ? 429
        : 502
    case "InternalFailure":
      return 500
  }
}

export const publicMessage = (error: GatewayError): string => {
  switch (error._tag) {
    case "ModelNotFound":
      return `Model '${error.model}' was not found`
    case "UpstreamFailure":
      return error.kind === "model_not_found" && error.model !== undefined
        ? `Model '${error.model}' was not found`
        : error.message
    default:
      return error.message
  }
}
