import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Semaphore
} from "effect"
import { AppConfig } from "../config.js"
import {
  QueueFull,
  QueueTimeout,
  RequestTimeout
} from "../domain/GatewayError.js"

export interface GenerationLimiterService {
  readonly run: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | QueueFull | QueueTimeout | RequestTimeout, R>
}

export class GenerationLimiter extends Context.Service<
  GenerationLimiter,
  GenerationLimiterService
>()("cc-api/GenerationLimiter") {}

export const layer: Layer.Layer<GenerationLimiter, never, AppConfig> =
  Layer.effect(GenerationLimiter)(
    Effect.gen(function*() {
      const config = yield* AppConfig
      const admission = yield* Semaphore.make(
        config.maxConcurrency + config.queueCapacity
      )
      const generation = yield* Semaphore.make(config.maxConcurrency)
      const run: GenerationLimiterService["run"] = (effect) => {
        const acquire = Semaphore.take(generation, 1).pipe(
          Effect.timeout(config.queueTimeoutMs),
          Effect.mapError(() =>
            new QueueTimeout({ message: "Generation queue wait timed out" })
          )
        )
        const execute = Effect.acquireUseRelease(
          acquire,
          () => effect.pipe(
            Effect.timeout(config.requestTimeoutMs),
            Effect.mapError((error) =>
              Cause.isTimeoutError(error)
                ? new RequestTimeout({ message: "Generation request timed out" })
                : error
            )
          ),
          (permits) => Semaphore.release(generation, permits)
        )
        return Semaphore.withPermitsIfAvailable(admission, 1)(execute).pipe(
          Effect.flatMap((result) =>
            Option.isSome(result)
              ? Effect.succeed(result.value)
              : Effect.fail(
                new QueueFull({ message: "Generation queue is full" })
              )
          )
        )
      }
      return { run }
    })
  )
