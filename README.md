# cc-api

一个只面向私有网络、自用部署的 Claude Agent SDK 协议网关。它把 Agent SDK 当作无状态模型使用，对外提供：

- `POST /v1/messages`：Anthropic Messages 兼容接口
- `POST /v1/responses`：OpenAI Responses 兼容接口
- `GET /v1/models`：启动时从 Agent SDK 读取的模型列表
- `GET /healthz`：无需鉴权的健康检查

协议消息统一转换为 Effect AI `Prompt`，模型结果统一使用 Effect AI `Response`。客户端工具不会在服务端执行：服务只返回 tool call，调用者执行后，在下一次请求中回放完整上下文和 tool result。

## 运行

需要 Node.js 22、pnpm 10，以及可用的 Claude Code 本地登录或 OAuth token。

```sh
cp .env.example .env
direnv allow
pnpm install --frozen-lockfile
pnpm dev
```

`CC_API_KEY` 必填。默认监听 `0.0.0.0:8787`，适合由 Tailscale ACL、主机防火墙和 API key 共同保护。不要把此服务暴露为公开代理。

裸机运行时，Agent SDK 会读取当前用户已有的 Claude Code 登录。服务启动时会初始化 SDK 并读取支持的模型；凭证不可用时进程直接启动失败。

## 鉴权

| 路由 | 请求头 |
| --- | --- |
| `/v1/messages` | `x-api-key: $CC_API_KEY` |
| `/v1/responses` | `Authorization: Bearer $CC_API_KEY` |
| `/v1/models` | `Authorization: Bearer $CC_API_KEY` |
| `/healthz` | 无 |

## Anthropic Messages 示例

```sh
curl http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" \
  -H "x-api-key: $CC_API_KEY" \
  -d '{
    "model": "sonnet",
    "max_tokens": 1024,
    "messages": [{"role":"user","content":"查一下上海天气"}],
    "tools": [{
      "name": "weather",
      "description": "读取城市天气",
      "input_schema": {
        "type": "object",
        "properties": {"city":{"type":"string"}},
        "required": ["city"],
        "additionalProperties": false
      }
    }]
  }'
```

tool call 会以原生 Anthropic `tool_use` block 返回。服务生成 call ID，支持多个调用以及文字和调用交错出现。

## OpenAI Responses 示例

```sh
curl http://127.0.0.1:8787/v1/responses \
  -H "content-type: application/json" \
  -H "authorization: Bearer $CC_API_KEY" \
  -d '{
    "model": "sonnet",
    "input": "写一句问候",
    "tools": []
  }'
```

普通 `type: "function"` 工具会以 Responses API `function_call` item 返回。调用者执行工具后，应把 `function_call` 和 `function_call_output` 连同其他历史一起放入下一次 `input`。

## 工具 Schema

- 常见 JSON Schema 子集会导入 Effect Schema，并由 Effect Schema 校验参数。
- 复杂关键字会自动降级为 Ajv 校验；模型侧改用 `arguments_json`，对外仍转换为正常结构化参数。
- 第一次工具参数不合法时，服务会隐藏该结果并进行一次修复调用。
- 第二次仍不合法时返回 `502`，不会把非法 tool call 暴露给调用者。
- 两次真实调用的 token usage 会合并到成功响应中。

所有 Anthropic server tools、OpenAI built-in/server tools、Claude Code 内建工具、MCP、plugins、skills 和项目设置均被关闭或拒绝。Agent SDK 固定 `maxTurns: 1`，也不配置 fallback model。

## 图片

- 支持 `image/jpeg`、`image/png`、`image/gif`、`image/webp` 的 Base64 data URL。
- 公网 HTTP(S) 图片 URL 原样交给上游，不下载、不落盘、不转换 Base64。
- 私有 LAN/Tailscale URL 通常无法被上游访问，请由客户端改传 Base64。
- v1 不支持 Files API、`file_id`、PDF 或 document block。

## Thinking

Anthropic thinking、signature 和 redacted thinking 会从 Agent SDK 响应映射回来。OpenAI reasoning effort 会尽量映射到 Agent SDK thinking/effort。因为服务无状态且历史通过安全 XML 回放，语义上下文可延续，但不保证 Anthropic 原生签名链连续。

## 明确限制

- 不接受 HTTP `stream: true`。
- 不保存 conversation、response 或 session；客户端必须回放完整历史。
- OpenAI `background: true` 返回 `400`。
- `previous_response_id` / `conversation` 只有在 `input` 已包含明显回放历史时才会忽略，否则返回 `400`。
- OpenAI generation knobs 会接受、忽略并仅记录字段数量，不传入未文档化的 Agent SDK 参数。
- 普通未知字段会被忽略；响应不增加额外 ignored-field header。

默认生成并发为 4，额外排队容量为 32，排队超时 30 秒，请求执行超时 5 分钟。可通过 `.env.example` 中的变量调整。

## Nix

开发环境：

```sh
direnv allow
```

构建、检查并运行生产包：

```sh
nix build path:.#default
nix run path:.
```

构建 OCI/Docker 镜像：

```sh
nix build path:.#container
docker load < result
```

镜像中不包含 Claude 凭证、`CC_API_KEY` 或 `.env`。

Docker 推荐先在可信主机执行 `claude setup-token`，然后把短期 token 放在仓库外、权限为 `0600` 的环境文件中：

```text
CC_API_KEY=replace-with-a-long-random-value
CLAUDE_CODE_OAUTH_TOKEN=replace-with-setup-token
```

```sh
docker run --rm \
  --env-file /secure/path/cc-api.env \
  -p 8787:8787 \
  cc-api:latest
```

若只想从 Tailscale 访问，可把宿主机端口绑定到 Tailscale 地址，例如：

```sh
docker run --rm \
  --env-file /secure/path/cc-api.env \
  -p 100.x.y.z:8787:8787 \
  cc-api:latest
```

## 验证

```sh
pnpm check
pnpm test
pnpm build
nix flake check path:.
nix build path:.#default
nix build path:.#container
```

项目 TypeScript 源码不使用命令式循环、可变 `let` 或直接异常抛出；外部边界错误全部进入 Effect error channel。
