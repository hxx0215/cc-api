import { Effect, Ref } from "effect"
import { describe, expect, it } from "vitest"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { AgentSdk, type AgentSdkService } from "../src/ai/AgentSdk.js"
import { Gateway } from "../src/ai/Gateway.js"
import { decode as decodeAnthropic } from "../src/protocol/anthropic/Decoder.js"
import { layer as GatewayLive } from "../src/ai/Gateway.js"

const resultMessage = (structuredOutput: unknown): SDKMessage => ({
  type: "result",
  subtype: "success",
  duration_ms: 1,
  duration_api_ms: 1,
  is_error: false,
  num_turns: 1,
  result: "",
  stop_reason: "tool_use",
  total_cost_usd: 0,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    server_tool_use: null,
    service_tier: null,
    cache_creation: null,
    inference_geo: null
  },
  modelUsage: {},
  permission_denials: [],
  structured_output: structuredOutput,
  uuid: "result",
  session_id: "session"
} as unknown as SDKMessage)

describe("gateway", () => {
  it("repairs invalid tool arguments once and aggregates usage", async () => {
    const program = Effect.gen(function*() {
      const calls = yield* Ref.make(0)
      const sdk: AgentSdkService = {
        run: () => Ref.getAndUpdate(calls, (value) => value + 1).pipe(
          Effect.map((index) => [
            resultMessage(index === 0
              ? {
                parts: [
                  { type: "tool_call", name: "lookup", arguments: { id: "bad" } }
                ]
              }
              : {
                parts: [
                  { type: "tool_call", name: "lookup", arguments: { id: 42 } }
                ]
              })
          ])
        ),
        supportedModels: Effect.succeed([])
      }
      const command = yield* decodeAnthropic({
        model: "sonnet",
        max_tokens: 256,
        tool_choice: { type: "any" },
        tools: [
          {
            name: "lookup",
            input_schema: {
              type: "object",
              properties: { id: { type: "integer" } },
              required: ["id"],
              additionalProperties: false
            }
          }
        ],
        messages: [{ role: "user", content: "lookup" }]
      })
      const response = yield* Effect.gen(function*() {
        const gateway = yield* Gateway
        return yield* gateway.generate(command)
      }).pipe(
        Effect.provide(GatewayLive),
        Effect.provideService(AgentSdk, sdk)
      )
      const callCount = yield* Ref.get(calls)
      return { response, callCount }
    })

    const { response, callCount } = await Effect.runPromise(program)
    expect(callCount).toBe(2)
    expect(response.toolCalls).toHaveLength(1)
    expect(response.usage.inputTokens.total).toBe(20)
    expect(response.usage.outputTokens.total).toBe(10)
  })
})
