import { WORKER_STARTUP_RECOVERY_DELAY_MS, WORKER_TICK_INTERVAL_MS } from '../defaults.js'

// Building blocks of the queue worker, free of Payload imports so they can be unit-tested.

/** Whether the startup recovery may run: only once the previous worker is surely gone. */
export const startupRecoveryDue = (
  bootTime: number,
  now: number,
  delayMs = WORKER_STARTUP_RECOVERY_DELAY_MS,
) => now - bootTime >= delayMs

/** Resolves `true` when the promise settled within `ms`, `false` when the time ran out. */
export const settlesWithin = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      timedOut,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Time until the next tick slot, so ticks stay on the interval like a cron with `protect`. */
export const nextTickDelay = (elapsedMs: number, intervalMs = WORKER_TICK_INTERVAL_MS) =>
  intervalMs - (Math.max(0, elapsedMs) % intervalMs)

/**
 * Runs `tick` every `intervalMs`, never two at a time (a tick that runs long delays the next one
 * instead of overlapping it). `stop` makes it pick up nothing new and waits up to `maxWaitMs` for
 * a running tick; it resolves `true` when the loop ended in time.
 */
export const startJobsWorker = ({
  intervalMs = WORKER_TICK_INTERVAL_MS,
  onError,
  tick,
}: {
  intervalMs?: number
  onError: (error: unknown) => void
  tick: () => Promise<void>
}) => {
  let stopping = false
  let wake: (() => void) | undefined

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
      wake = done
    })

  const loop = (async () => {
    while (!stopping) {
      const startedAt = Date.now()
      try {
        await tick()
      } catch (error) {
        onError(error)
      }
      if (stopping) break
      await sleep(nextTickDelay(Date.now() - startedAt, intervalMs))
    }
  })()

  return {
    stop: (maxWaitMs: number) => {
      stopping = true
      wake?.()
      return settlesWithin(loop, maxWaitMs)
    },
  }
}
