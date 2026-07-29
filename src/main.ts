import { createServer } from "node:http"
import { Config, Layer } from "effect"
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { HttpRouter } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { layer as AgentSdkLive } from "./ai/AgentSdk.js"
import { layer as GatewayLive } from "./ai/Gateway.js"
import { layer as ModelCatalogLive } from "./ai/ModelCatalog.js"
import { layer as AppConfigLive } from "./config.js"
import { Api } from "./http/Api.js"
import { layer as HandlersLive } from "./http/Handlers.js"
import { layer as LimiterLive } from "./http/Limiter.js"

const FoundationLive = Layer.merge(AppConfigLive, AgentSdkLive)

const ServicesLive = Layer.mergeAll(
  GatewayLive,
  ModelCatalogLive,
  LimiterLive
).pipe(Layer.provideMerge(FoundationLive))

const RoutesLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(HandlersLive.pipe(Layer.provide(ServicesLive)))
)

const ServerLive = HttpRouter.serve(RoutesLive, {
  disableLogger: true
}).pipe(
  Layer.provide(
    NodeHttpServer.layerConfig(createServer, {
      host: Config.nonEmptyString("HOST").pipe(Config.withDefault("0.0.0.0")),
      port: Config.int("PORT").pipe(Config.withDefault(8787))
    })
  )
)

NodeRuntime.runMain(Layer.launch(ServerLive))
