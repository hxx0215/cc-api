import { createHash, timingSafeEqual } from "node:crypto"
import { Effect } from "effect"
import { Unauthorized } from "../domain/GatewayError.js"

const digest = (value: string): Buffer =>
  createHash("sha256").update(value, "utf8").digest()

const matches = (
  received: string | undefined,
  expected: string
): Effect.Effect<boolean> =>
  received === undefined
    ? Effect.succeed(false)
    : Effect.try({
      try: () => timingSafeEqual(digest(received), digest(expected)),
      catch: () => false
    }).pipe(Effect.orElseSucceed(() => false))

const authorize = (
  received: string | undefined,
  expected: string
): Effect.Effect<void, Unauthorized> =>
  matches(received, expected).pipe(
    Effect.flatMap((valid) =>
      valid
        ? Effect.void
        : Effect.fail(
          new Unauthorized({ message: "Invalid authentication credentials" })
        )
    )
  )

const bearerToken = (header: string | undefined): string | undefined => {
  const match = header?.match(/^Bearer\s+(.+)$/i)
  return match?.[1]
}

export const authorizeAnthropic = (
  headers: Readonly<Record<string, string | undefined>>,
  expected: string
): Effect.Effect<void, Unauthorized> =>
  authorize(headers["x-api-key"], expected)

export const authorizeOpenAi = (
  headers: Readonly<Record<string, string | undefined>>,
  expected: string
): Effect.Effect<void, Unauthorized> =>
  authorize(bearerToken(headers.authorization), expected)
