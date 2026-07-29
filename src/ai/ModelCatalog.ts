import { Context, Effect, Layer } from "effect"
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk"
import { AgentSdk } from "./AgentSdk.js"
import type { UpstreamFailure } from "../domain/GatewayError.js"

export interface ModelCatalogService {
  readonly models: ReadonlyArray<ModelInfo>
}

export class ModelCatalog extends Context.Service<ModelCatalog, ModelCatalogService>()(
  "cc-api/ModelCatalog"
) {}

export const layer: Layer.Layer<ModelCatalog, UpstreamFailure, AgentSdk> =
  Layer.effect(ModelCatalog)(
    Effect.gen(function*() {
      const sdk = yield* AgentSdk
      const models = yield* sdk.supportedModels
      return { models }
    })
  )
