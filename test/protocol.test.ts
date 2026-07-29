import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { decode as decodeAnthropic } from "../src/protocol/anthropic/Decoder.js"
import { decode as decodeOpenAi } from "../src/protocol/openai/Decoder.js"

describe("protocol decoders", () => {
  it("decodes Anthropic history with multiple tool calls and results", async () => {
    const command = await Effect.runPromise(decodeAnthropic({
      model: "sonnet",
      max_tokens: 1024,
      tools: [
        {
          name: "weather",
          description: "Read weather",
          input_schema: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
            additionalProperties: false
          }
        }
      ],
      messages: [
        { role: "user", content: "Weather in two cities" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "a", name: "weather", input: { city: "A" } },
            { type: "tool_use", id: "b", name: "weather", input: { city: "B" } }
          ]
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "a", content: "sunny" },
            { type: "tool_result", tool_use_id: "b", content: "rain" }
          ]
        }
      ]
    }))

    expect(command.prompt.content).toHaveLength(3)
    expect(command.tools).toHaveLength(1)
    expect(command.tools[0]?.argumentMode).toBe("arguments")
  })

  it("rejects Anthropic server tools", async () => {
    const result = await Effect.runPromise(
      Effect.result(decodeAnthropic({
        model: "sonnet",
        max_tokens: 64,
        tools: [
          {
            type: "web_search_20250305",
            name: "web_search",
            input_schema: { type: "object" }
          }
        ],
        messages: [{ role: "user", content: "hello" }]
      }))
    )

    expect(result._tag).toBe("Failure")
  })

  it("decodes OpenAI Responses replay and correlates function output", async () => {
    const command = await Effect.runPromise(decodeOpenAi({
      model: "sonnet",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Use a tool" }]
        },
        {
          type: "function_call",
          call_id: "call_1",
          name: "lookup",
          arguments: "{\"id\":1}"
        },
        {
          type: "function_call_output",
          call_id: "call_1",
          output: "done"
        }
      ],
      tools: [
        {
          type: "function",
          name: "lookup",
          parameters: {
            type: "object",
            properties: { id: { type: "integer" } },
            required: ["id"]
          }
        }
      ]
    }))

    expect(command.prompt.content.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool"
    ])
  })
})
