import type { PayloadRequest } from 'payload'

import { CLEANUP_JOBS_TASK, REQUEUE_STALLED_MEDIA_TASK } from '../defaults.js'
import { releaseStalledJobs } from '../stalled/stalledJobs.js'
import { getMediaQueueOptions } from '../store.js'
import { requeueStalledMedia, type RequeueResult } from '../tasks/requeueStalledMedia.js'

export const STARTUP_RECOVERY_REASON =
  'The worker that ran this job stopped before it finished (deploy, restart or out of memory). Marked failed when the next worker started.'

export type StartupRecoveryArgs = {
  bootTime: number
  now: number
  req: PayloadRequest
  /** Everything claimed before this worker started is stalled. */
  stalledAfterMs: number
}

/**
 * Releases the jobs a previous worker left `processing`: everything claimed before `bootTime`,
 * since this worker only claims jobs after it started. Media are requeued (or failed after
 * repeated stalls), the plugin's maintenance runs and the `releaseTasks` of the project are
 * marked failed so their schedules fire again.
 */
export const recoverJobsFromPreviousWorker = async ({
  bootTime,
  now = Date.now(),
  releaseTasks = [],
  req,
}: {
  bootTime: number
  now?: number
  /** Extra task slugs (the project's own scheduled tasks) to release. */
  releaseTasks?: string[]
  req: PayloadRequest
}): Promise<{ media: RequeueResult; released: number }> => {
  const options = getMediaQueueOptions(req.payload)
  const stalledAfterMs = Math.max(0, now - bootTime)

  const media =
    options.mode === 'queue'
      ? await requeueStalledMedia({ jobsReason: STARTUP_RECOVERY_REASON, now, req, stalledAfterMs })
      : { failed: 0, requeued: 0 }

  const maintenance = [
    ...(options.cleanup ? [CLEANUP_JOBS_TASK] : []),
    ...(options.watchdog ? [REQUEUE_STALLED_MEDIA_TASK] : []),
  ]

  let released = 0
  for (const taskSlug of maintenance) {
    released += await releaseStalledJobs({
      now,
      queue: options.queues.maintenance,
      reason: STARTUP_RECOVERY_REASON,
      req,
      stalledAfterMs,
      taskSlug,
    })
  }
  for (const taskSlug of releaseTasks) {
    released += await releaseStalledJobs({
      now,
      reason: STARTUP_RECOVERY_REASON,
      req,
      stalledAfterMs,
      taskSlug,
    })
  }

  return { media, released }
}
