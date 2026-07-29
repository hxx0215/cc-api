import { Effect, Layer } from "effect"
import { NodeHttpServer } from "@effect/platform-node"
import { HttpRouter } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { Gateway, type GatewayService } from "../src/ai/Gateway.js"
import { ModelCatalog } from "../src/ai/ModelCatalog.js"
import { AppConfig, type AppConfigValue } from "../src/config.js"
import { InternalFailure } from "../src/domain/GatewayError.js"
import { Api } from "../src/http/Api.js"
import { layer as HandlersLive } from "../src/http/Handlers.js"
import {
  GenerationLimiter,
  type GenerationLimiterService
} from "../src/http/Limiter.js"
import { describe, expect, it } from "vitest"

const config: AppConfigValue = {
  apiKey: "secret",
  host: "127.0.0.1",
  port: 8787,
  maxConcurrency: 1,
  queueCapacity: 1,
  queueTimeoutMs: 1_000,
  requestTimeoutMs: 1_000
}

const gateway: GatewayService = {
  generate: () => Effect.fail(
    new InternalFailure({ message: "Generation is unavailable in this test" })
  )
}

const limiter: GenerationLimiterService = {
  run: (effect) => effect
}

const Services = Layer.mergeAll(
  Layer.succeed(AppConfig)(config),
  Layer.succeed(Gateway)(gateway),
  Layer.succeed(GenerationLimiter)(limiter),
  Layer.succeed(ModelCatalog)({
    models: [{
      value: "sonnet",
      displayName: "Sonnet",
      description: "Test model"
    }]
  })
)

const Routes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(HandlersLive.pipe(Layer.provide(Services))),
  Layer.provide(NodeHttpServer.layerHttpServices)
)

describe("HTTP API", () => {
  it("serves health and authenticated models", async () => {
    const web = HttpRouter.toWebHandler(Routes, { disableLogger: true })
    const health = await web.handler(new Request("http://local/healthz"))
    const models = await web.handler(new Request("http://local/v1/models", {
      headers: { authorization: "Bearer secret" }
    }))
    const body = await models.json() as {
      readonly data: ReadonlyArray<{ readonly id: string }>
    }
    await web.dispose()

    expect(health.status).toBe(200)
    expect(models.status).toBe(200)
    expect(body.data[0]?.id).toBe("sonnet")
  })
})
