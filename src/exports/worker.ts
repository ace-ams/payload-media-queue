import type { Payload, SanitizedConfig } from 'payload'

import { createLocalReq, getPayload } from 'payload'

import {
  WORKER_SHUTDOWN_MAX_WAIT_MS,
  WORKER_STARTUP_RECOVERY_DELAY_MS,
  WORKER_TICK_INTERVAL_MS,
} from '../defaults.js'
import { getMediaQueueOptions } from '../store.js'
import { reportTaskError } from '../tasks/reportTaskError.js'
import { startJobsWorker, startupRecoveryDue } from '../worker/loop.js'
import { recoverJobsFromPreviousWorker, type StartupRecoveryArgs } from '../worker/recovery.js'

export {
  nextTickDelay,
  settlesWithin,
  startJobsWorker,
  startupRecoveryDue,
} from '../worker/loop.js'
export {
  recoverJobsFromPreviousWorker,
  STARTUP_RECOVERY_REASON,
  type StartupRecoveryArgs,
} from '../worker/recovery.js'

export type RunJobsWorkerOptions = {
  /** The Payload config (`import config from '@payload-config'`). */
  config: Promise<SanitizedConfig> | SanitizedConfig
  /** Milliseconds between ticks. Default 10 s. */
  intervalMs?: number
  /**
   * Jobs per tick. Default 1: one image at a time keeps the worker's memory to a single image.
   * Raise it only with a bigger instance.
   */
  jobsPerTick?: number
  /** Called once after the startup recovery, for the project's own clean-up. */
  onStartupRecovery?: (args: StartupRecoveryArgs) => Promise<void> | void
  /** Queues to run. Default: all queues (the plugin's and the project's). */
  queues?: 'all' | string[]
  /** The project's own scheduled task slugs to release when they were left `processing`. */
  releaseTasks?: string[]
  /** Run scheduled tasks (cleanup, watchdog, the project's own). Default `true`. */
  runSchedules?: boolean
  /** Threads per sharp operation (`sharp.concurrency`). Default 1, for a 1 vCPU instance. */
  sharpConcurrency?: number
  /** How long to wait for the running job on SIGTERM. Default 90 s (DigitalOcean kills at 120 s). */
  shutdownMaxWaitMs?: number
  /** How long after boot to recover jobs of the previous worker. Default 5 minutes. */
  startupRecoveryDelayMs?: number
}

type SharpModule = { cache?: (options: boolean) => void; concurrency?: (threads: number) => void }

/**
 * The queue worker. Start it with `payload run` so it gets Payload's env loading:
 *
 * ```ts
 * // src/worker.ts
 * import config from '@payload-config'
 * import { runJobsWorker } from '@ace-ams/payload-media-queue/worker'
 *
 * await runJobsWorker({ config })
 * ```
 * ```json
 * "jobs:worker": "cross-env NODE_OPTIONS=--no-deprecation PAYLOAD_JOBS_WORKER=true payload run src/worker.ts"
 * ```
 *
 * It replaces `payload jobs:run --cron`, which cannot stop cleanly: on SIGTERM it dies mid-job and
 * leaves that job `processing` forever. Resolves once the worker has stopped.
 */
export const runJobsWorker = async ({
  config,
  intervalMs = WORKER_TICK_INTERVAL_MS,
  jobsPerTick = 1,
  onStartupRecovery,
  queues = 'all',
  releaseTasks,
  runSchedules = true,
  sharpConcurrency = 1,
  shutdownMaxWaitMs = WORKER_SHUTDOWN_MAX_WAIT_MS,
  startupRecoveryDelayMs = WORKER_STARTUP_RECOVERY_DELAY_MS,
}: RunJobsWorkerOptions): Promise<Payload> => {
  const bootTime = Date.now()
  const payload = await getPayload({ config: await config })
  const options = getMediaQueueOptions(payload)

  if (options.mode === 'queue' && !options.isWorker) {
    payload.logger.warn(
      '[media-queue] The worker runs without PAYLOAD_JOBS_WORKER=true, so sharp is off and image jobs will fail. Set it in the jobs:worker script.',
    )
  }

  const sharp = payload.config.sharp as SharpModule | undefined
  sharp?.concurrency?.(sharpConcurrency)
  sharp?.cache?.(false)

  let recoveryDone = false
  const worker = startJobsWorker({
    intervalMs,
    onError: (error) =>
      payload.logger.error({ err: error, msg: '[media-queue] Worker tick failed' }),
    tick: async () => {
      if (!recoveryDone && startupRecoveryDue(bootTime, Date.now(), startupRecoveryDelayMs)) {
        recoveryDone = true
        const req = await createLocalReq({}, payload)
        try {
          const now = Date.now()
          const recovered = await recoverJobsFromPreviousWorker({
            bootTime,
            now,
            releaseTasks,
            req,
          })
          payload.logger.info({
            msg: '[media-queue] Recovered jobs of the previous worker',
            ...recovered,
          })
          await onStartupRecovery?.({ bootTime, now, req, stalledAfterMs: now - bootTime })
        } catch (error) {
          // The watchdog still recovers them later.
          await reportTaskError(options.onTaskError, {
            error,
            req,
            taskSlug: 'workerStartupRecovery',
          })
        }
      }

      const all = queues === 'all'
      if (runSchedules) {
        if (all) await payload.jobs.handleSchedules({ allQueues: true })
        else for (const queue of queues) await payload.jobs.handleSchedules({ queue })
      }
      if (all) await payload.jobs.run({ allQueues: true, limit: jobsPerTick })
      else for (const queue of queues) await payload.jobs.run({ limit: jobsPerTick, queue })
    },
  })

  payload.logger.info('[media-queue] Jobs worker started')

  const signal = await new Promise<NodeJS.Signals>((resolve) => {
    // `on`, not `once`: npm and cross-env both forward Ctrl+C, and a second signal must not hit
    // Node's default handler, which would kill the running job after all.
    process.on('SIGTERM', () => resolve('SIGTERM'))
    process.on('SIGINT', () => resolve('SIGINT'))
  })

  payload.logger.info(`[media-queue] Jobs worker got ${signal}; finishing the running job`)
  const finished = await worker.stop(shutdownMaxWaitMs)
  if (!finished) {
    payload.logger.warn(
      `[media-queue] The running job did not finish within ${shutdownMaxWaitMs / 1000} s; stopping anyway. The next worker recovers it.`,
    )
  } else {
    // Only once nothing runs any more: closing the connection under a running job would fail it.
    await payload.destroy()
  }
  payload.logger.info('[media-queue] Jobs worker stopped')
  return payload
}
