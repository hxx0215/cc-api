import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup
} from "effect/unstable/httpapi"

const GatewayGroup = HttpApiGroup.make("gateway").add(
  HttpApiEndpoint.get("health", "/healthz"),
  HttpApiEndpoint.get("models", "/v1/models"),
  HttpApiEndpoint.post("anthropicMessages", "/v1/messages"),
  HttpApiEndpoint.post("openAiResponses", "/v1/responses")
)

export const Api = HttpApi.make("cc-api").add(GatewayGroup)
