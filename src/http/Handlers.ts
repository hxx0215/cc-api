import { randomUUID } from "node:crypto"
import { Clock, Effect } from "effect"
import {
  HttpApiBuilder
} from "effect/unstable/httpapi"
import {
  HttpServerResponse,
  type HttpServerRequest
} from "effect/unstable/http"
import { Gateway, type GatewayService } from "../ai/Gateway.js"
import { ModelCatalog } from "../ai/ModelCatalog.js"
import { AppConfig, type AppConfigValue } from "../config.js"
import {
  type GatewayError,
  InternalFailure,
  InvalidRequest,
  publicMessage,
  statusCode
} from "../domain/GatewayError.js"
import { decode as decodeAnthropic } from "../protocol/anthropic/Decoder.js"
import { encode as encodeAnthropic } from "../protocol/anthropic/Encoder.js"
import { decode as decodeOpenAi } from "../protocol/openai/Decoder.js"
import { encode as encodeOpenAi } from "../protocol/openai/Encoder.js"
import type { GenerationCommand } from "../protocol/GenerationCommand.js"
import { Api } from "./Api.js"
import { authorizeAnthropic, authorizeOpenAi } from "./Auth.js"
import {
  GenerationLimiter,
  type GenerationLimiterService
} from "./Limiter.js"

type RouteKind = "anthropic" | "models" | "openai"

const requestId: Effect.Effect<string, InternalFailure> = Effect.try({
  try: randomUUID,
  catch: () => new InternalFailure({ message: "Unable to generate request ID" })
})

const jsonResponse = (
  body: unknown,
  status: number,
  id: string
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "x-request-id": id }
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        HttpServerResponse.text("Internal Server Error", {
          status: 500,
          headers: { "x-request-id": id }
        })
      )
    )
  )

const readJson = (
  request: HttpServerRequest.HttpServerRequest
): Effect.Effect<unknown, InvalidRequest> =>
  request.json.pipe(
    Effect.mapError(() =>
      new InvalidRequest({ message: "Request body must contain valid JSON" })
    )
  )

const anthropicErrorType = (error: GatewayError): string =>
  error._tag === "Unauthorized"
    ? "authentication_error"
    : error._tag === "ModelNotFound" ||
        error._tag === "UpstreamFailure" && error.kind === "model_not_found"
    ? "not_found_error"
    : error._tag === "QueueFull" ||
        error._tag === "QueueTimeout" ||
        error._tag === "UpstreamFailure" &&
          (error.kind === "rate_limit" || error.kind === "overloaded")
    ? "rate_limit_error"
    : statusCode(error) >= 500
    ? "api_error"
    : "invalid_request_error"

const openAiErrorType = (error: GatewayError): string =>
  error._tag === "Unauthorized"
    ? "authentication_error"
    : statusCode(error) >= 500
    ? "server_error"
    : "invalid_request_error"

const errorBody = (
  route: RouteKind,
  error: GatewayError
): Readonly<Record<string, unknown>> =>
  route === "anthropic"
    ? {
      type: "error",
      error: {
        type: anthropicErrorType(error),
        message: publicMessage(error)
      }
    }
    : {
      error: {
        message: publicMessage(error),
        type: openAiErrorType(error),
        param: error._tag === "InvalidRequest" ? error.parameter ?? null : null,
        code: error._tag
      }
    }

const renderError = (
  route: RouteKind,
  error: GatewayError,
  id: string
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  jsonResponse(errorBody(route, error), statusCode(error), id)

const logSuccess = (
  id: string,
  route: string,
  command: GenerationCommand,
  startedAt: number,
  inputTokens: number,
  outputTokens: number
): Effect.Effect<void> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((endedAt) =>
      Effect.logInfo({
        requestId: id,
        route,
        model: command.model,
        messageCount: command.prompt.content.length,
        toolCount: command.tools.length,
        ignoredFieldCount: command.ignoredFields.length,
        durationMs: endedAt - startedAt,
        inputTokens,
        outputTokens
      })
    )
  )

const logFailure = (
  id: string,
  route: string,
  startedAt: number,
  error: GatewayError
): Effect.Effect<void> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((endedAt) =>
      Effect.logError({
        requestId: id,
        route,
        durationMs: endedAt - startedAt,
        errorTag: error._tag
      })
    )
  )

const handleGeneration = (
  route: "anthropic" | "openai",
  request: HttpServerRequest.HttpServerRequest,
  config: AppConfigValue,
  gateway: GatewayService,
  limiter: GenerationLimiterService
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function*() {
    const id = yield* requestId
    const startedAt = yield* Clock.currentTimeMillis
    const authorize = route === "anthropic" ? authorizeAnthropic : authorizeOpenAi
    const program = Effect.gen(function*() {
      yield* authorize(request.headers, config.apiKey)
      const body = yield* readJson(request)
      const command = yield* route === "anthropic"
        ? decodeAnthropic(body)
        : decodeOpenAi(body)
      const response = yield* limiter.run(gateway.generate(command))
      const encoded = yield* route === "anthropic"
        ? Effect.succeed(encodeAnthropic(response, command))
        : encodeOpenAi(response, command)
      yield* logSuccess(
        id,
        route === "anthropic" ? "/v1/messages" : "/v1/responses",
        command,
        startedAt,
        response.usage.inputTokens.total ?? 0,
        response.usage.outputTokens.total ?? 0
      )
      return yield* jsonResponse(encoded, 200, id)
    })
    return yield* program.pipe(
      Effect.catch((error: GatewayError) =>
        logFailure(
          id,
          route === "anthropic" ? "/v1/messages" : "/v1/responses",
          startedAt,
          error
        ).pipe(Effect.andThen(renderError(route, error, id)))
      ),
      Effect.catchCause(() =>
        renderError(
          route,
          new InternalFailure({ message: "Internal server error" }),
          id
        )
      )
    )
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(HttpServerResponse.text("Internal Server Error", { status: 500 }))
    )
  )

export const layer = HttpApiBuilder.group(
  Api,
  "gateway",
  (handlers) =>
    Effect.gen(function*() {
      const config = yield* AppConfig
      const gateway = yield* Gateway
      const limiter = yield* GenerationLimiter
      const catalog = yield* ModelCatalog
      return handlers
        .handleRaw("health", () =>
          jsonResponse({ status: "ok" }, 200, "healthz")
        )
        .handleRaw("models", ({ request }) =>
          Effect.gen(function*() {
            const id = yield* requestId
            const response = yield* authorizeOpenAi(request.headers, config.apiKey).pipe(
              Effect.andThen(
                jsonResponse({
                  object: "list",
                  data: catalog.models.map((model) => ({
                    id: model.value,
                    object: "model",
                    created: 0,
                    owned_by: "anthropic",
                    display_name: model.displayName,
                    description: model.description
                  }))
                }, 200, id)
              ),
              Effect.catch((error: GatewayError) => renderError("models", error, id))
            )
            return response
          }).pipe(
            Effect.catchCause(() =>
              Effect.succeed(HttpServerResponse.text("Internal Server Error", { status: 500 }))
            )
          )
        )
        .handleRaw("anthropicMessages", ({ request }) =>
          handleGeneration("anthropic", request, config, gateway, limiter)
        )
        .handleRaw("openAiResponses", ({ request }) =>
          handleGeneration("openai", request, config, gateway, limiter)
        )
    })
)
