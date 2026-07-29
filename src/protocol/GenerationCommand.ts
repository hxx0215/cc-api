import type { LanguageModel, Prompt } from "effect/unstable/ai"
import type { EffortLevel, ThinkingConfig } from "@anthropic-ai/claude-agent-sdk"
import type { PreparedTool } from "../ai/ToolValidation.js"

export type ProtocolKind = "anthropic" | "openai"

export interface GenerationSettings {
  readonly protocol: ProtocolKind
  readonly maxOutputTokens?: number
  readonly stopSequences: ReadonlyArray<string>
  readonly thinking?: ThinkingConfig
  readonly effort?: EffortLevel
}

export interface GenerationCommand {
  readonly model: string
  readonly prompt: Prompt.Prompt
  readonly tools: ReadonlyArray<PreparedTool>
  readonly toolChoice: LanguageModel.ToolChoice<string>
  readonly settings: GenerationSettings
  readonly ignoredFields: ReadonlyArray<string>
}
