import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { prepareTool } from "../src/ai/ToolValidation.js"
import { validateStructuredOutput } from "../src/ai/StructuredOutput.js"

describe("tool validation", () => {
  it("uses Effect Schema on the structured subset", async () => {
    const tool = await Effect.runPromise(prepareTool(
      "lookup",
      undefined,
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
        additionalProperties: false
      }
    ))

    const parts = await Effect.runPromise(validateStructuredOutput({
      parts: [
        { type: "text", text: "I'll look." },
        { type: "tool_call", name: "lookup", arguments: { id: 1 } },
        { type: "tool_call", name: "lookup", arguments: { id: 2 } }
      ]
    }, [tool], "auto"))

    expect(tool.argumentMode).toBe("arguments")
    expect(parts).toHaveLength(3)
  })

  it("uses arguments_json when the schema needs Ajv", async () => {
    const tool = await Effect.runPromise(prepareTool(
      "conditional",
      undefined,
      {
        type: "object",
        properties: { mode: { type: "string" } },
        if: { properties: { mode: { const: "x" } } },
        then: { required: ["mode"] }
      }
    ))

    const parts = await Effect.runPromise(validateStructuredOutput({
      parts: [
        {
          type: "tool_call",
          name: "conditional",
          arguments_json: "{\"mode\":\"x\"}"
        }
      ]
    }, [tool], "required"))

    expect(tool.argumentMode).toBe("arguments_json")
    expect(parts[0]?.type).toBe("tool_call")
  })
})
