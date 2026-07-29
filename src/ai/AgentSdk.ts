import { Context, Effect, Layer, Stream } from "effect"
import {
  query,
  type ModelInfo,
  type Options,
  type SDKMessage,
  type SDKUserMessage
} from "@anthropic-ai/claude-agent-sdk"
import { UpstreamFailure } from "../domain/GatewayError.js"

export interface AgentRunRequest {
  readonly message: SDKUserMessage
  readonly options: Options
}

export interface AgentSdkService {
  readonly run: (
    request: AgentRunRequest
  ) => Effect.Effect<ReadonlyArray<SDKMessage>, UpstreamFailure>
  readonly supportedModels: Effect.Effect<ReadonlyArray<ModelInfo>, UpstreamFailure>
}

export class AgentSdk extends Context.Service<AgentSdk, AgentSdkService>()(
  "cc-api/AgentSdk"
) {}

const sdkFailure = (): UpstreamFailure =>
  new UpstreamFailure({
    kind: "transport",
    message: "Claude Agent SDK request failed"
  })

const isolationOptions = (systemPrompt: string): Options => ({
  tools: [],
  allowedTools: [],
  mcpServers: {},
  plugins: [],
  settingSources: [],
  skills: [],
  strictMcpConfig: true,
  persistSession: false,
  includePartialMessages: false,
  permissionMode: "dontAsk",
  maxTurns: 1,
  systemPrompt
})

const closeQuery = (
  controller: AbortController,
  sdkQuery: ReturnType<typeof query>
): Effect.Effect<void> =>
  Effect.all([
    Effect.try({
      try: () => controller.abort(),
      catch: sdkFailure
    }),
    Effect.try({
      try: () => sdkQuery.close(),
      catch: sdkFailure
    })
  ], { discard: true }).pipe(Effect.ignore)

const acquireQuery = (
  prompt: AsyncIterable<SDKUserMessage>,
  options: Options
) =>
  Effect.gen(function*() {
    const controller = yield* Effect.try({
      try: () => new AbortController(),
      catch: sdkFailure
    })
    const sdkQuery = yield* Effect.try({
      try: () => query({
        prompt,
        options: {
          ...options,
          ...isolationOptions(
            typeof options.systemPrompt === "string" ? options.systemPrompt : ""
          ),
          abortController: controller,
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.outputFormat === undefined ? {} : { outputFormat: options.outputFormat }),
          ...(options.thinking === undefined ? {} : { thinking: options.thinking }),
          ...(options.effort === undefined ? {} : { effort: options.effort })
        }
      }),
      catch: sdkFailure
    })
    return { controller, sdkQuery }
  })

const run = (
  request: AgentRunRequest
): Effect.Effect<ReadonlyArray<SDKMessage>, UpstreamFailure> =>
  Effect.acquireUseRelease(
    acquireQuery(Stream.toAsyncIterable(Stream.succeed(request.message)), request.options),
    ({ sdkQuery }) =>
      Stream.fromAsyncIterable(sdkQuery, sdkFailure).pipe(Stream.runCollect),
    ({ controller, sdkQuery }) => closeQuery(controller, sdkQuery)
  )

const supportedModels: Effect.Effect<ReadonlyArray<ModelInfo>, UpstreamFailure> =
  Effect.acquireUseRelease(
    acquireQuery(
      Stream.toAsyncIterable(Stream.empty),
      isolationOptions("Initialize the private model gateway.")
    ),
    ({ sdkQuery }) =>
      Effect.tryPromise({
        try: () => sdkQuery.supportedModels(),
        catch: sdkFailure
      }),
    ({ controller, sdkQuery }) => closeQuery(controller, sdkQuery)
  )

export const service: AgentSdkService = { run, supportedModels }

export const layer: Layer.Layer<AgentSdk> = Layer.succeed(AgentSdk)(service)
