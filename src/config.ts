import { Config, Context, Data, Effect, Layer, Schema } from "effect"

export interface AppConfigValue {
  readonly apiKey: string
  readonly host: string
  readonly port: number
  readonly maxConcurrency: number
  readonly queueCapacity: number
  readonly queueTimeoutMs: number
  readonly requestTimeoutMs: number
}

export class AppConfig extends Context.Service<AppConfig, AppConfigValue>()(
  "cc-api/AppConfig"
) {}

export class InvalidConfiguration extends Data.TaggedError("InvalidConfiguration")<{
  readonly message: string
}> {}

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const AppConfigSchema = Schema.Struct({
  apiKey: Schema.NonEmptyString,
  host: Schema.NonEmptyString,
  port: PositiveInt.check(Schema.isLessThanOrEqualTo(65_535)),
  maxConcurrency: PositiveInt,
  queueCapacity: NonNegativeInt,
  queueTimeoutMs: PositiveInt,
  requestTimeoutMs: PositiveInt
})

const RawConfig = Config.unwrap({
  apiKey: Config.nonEmptyString("CC_API_KEY"),
  host: Config.nonEmptyString("HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.int("PORT").pipe(Config.withDefault(8787)),
  maxConcurrency: Config.int("MAX_CONCURRENCY").pipe(Config.withDefault(4)),
  queueCapacity: Config.int("QUEUE_CAPACITY").pipe(Config.withDefault(32)),
  queueTimeoutMs: Config.int("QUEUE_TIMEOUT_MS").pipe(Config.withDefault(30_000)),
  requestTimeoutMs: Config.int("REQUEST_TIMEOUT_MS").pipe(Config.withDefault(300_000))
})

export const loadConfig: Effect.Effect<
  AppConfigValue,
  Config.ConfigError | InvalidConfiguration
> = Effect.gen(function*() {
  const raw = yield* RawConfig
  return yield* Schema.decodeUnknownEffect(AppConfigSchema)(raw).pipe(
    Effect.mapError((error) => new InvalidConfiguration({ message: error.message }))
  )
})

export const layer: Layer.Layer<AppConfig, Config.ConfigError | InvalidConfiguration> =
  Layer.effect(AppConfig)(loadConfig)
