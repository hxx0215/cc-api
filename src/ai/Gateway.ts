import { Context, Effect, Layer } from "effect"
import { AiError, LanguageModel, Tool, Toolkit } from "effect/unstable/ai"
import { AgentSdk } from "./AgentSdk.js"
import {
  fromAiError,
  makeAgentSdkLanguageModel
} from "./AgentSdkLanguageModel.js"
import type { GatewayError } from "../domain/GatewayError.js"
import type { GenerationCommand } from "../protocol/GenerationCommand.js"

export interface GatewayService {
  readonly generate: (
    command: GenerationCommand
  ) => Effect.Effect<LanguageModel.GenerateTextResponse<Record<string, Tool.Any>>, GatewayError>
}

export class Gateway extends Context.Service<Gateway, GatewayService>()(
  "cc-api/Gateway"
) {}

const disabledHandlerError = (): AiError.AiError =>
  new AiError.AiError({
    module: "Gateway",
    method: "toolHandler",
    reason: new AiError.InvalidRequestError({
      description: "Tool execution is delegated to the API caller"
    })
  })

const toolkit = (
  command: GenerationCommand
): Toolkit.WithHandler<Record<string, Tool.Any>> => ({
  tools: Object.fromEntries(
    command.tools.map((prepared) => [prepared.name, prepared.tool])
  ),
  handle: () => Effect.fail(disabledHandlerError())
})

export const layer: Layer.Layer<Gateway, never, AgentSdk> =
  Layer.effect(Gateway)(
    Effect.gen(function*() {
      const sdk = yield* AgentSdk
      return {
        generate: (command) =>
          Effect.gen(function*() {
            const model = yield* makeAgentSdkLanguageModel(sdk, command)
            return yield* model.generateText({
              prompt: command.prompt,
              toolkit: toolkit(command),
              toolChoice: command.toolChoice,
              disableToolCallResolution: true
            })
          }).pipe(Effect.mapError(fromAiError))
      }
    })
  )
