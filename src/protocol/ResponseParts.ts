import { Response, type LanguageModel, type Tool } from "effect/unstable/ai"
import { isRecord } from "./shared.js"

export type GatewayResponse = LanguageModel.GenerateTextResponse<Record<string, Tool.Any>>

export const responseMetadata = (
  response: GatewayResponse
): Response.ResponseMetadataPart | undefined =>
  response.content.find((part) => part.type === "response-metadata")

export const finishPart = (
  response: GatewayResponse
): Response.FinishPart | undefined =>
  response.content.find((part) => part.type === "finish")

export const finishMetadata = (
  response: GatewayResponse
): Readonly<Record<string, unknown>> | undefined => {
  const finish = finishPart(response)
  return finish !== undefined && isRecord(finish.metadata.cc_api)
    ? finish.metadata.cc_api
    : undefined
}

export const visibleParts = (
  response: GatewayResponse
): ReadonlyArray<Response.TextPart | Response.ReasoningPart | Response.ToolCallPart<string, unknown>> =>
  response.content.filter((part): part is
    | Response.TextPart
    | Response.ReasoningPart
    | Response.ToolCallPart<string, unknown> =>
    part.type === "text" || part.type === "reasoning" || part.type === "tool-call"
  )
