import type { PayloadRequest, TaskConfig, Where } from 'payload'

import { STALLED_AFTER_MS } from '../defaults.js'

// Payload's job runner sets `processing: true` on a job while it runs and clears it when the job
// ends. When the worker is killed mid-job (deploy, restart, out of memory) the job doc stays
// `processing: true` forever. For a scheduled task that is fatal: Payload's default
// beforeSchedule only schedules a new run while no job of that task is runnable or active, and a
// job stuck in `processing` counts as active, so the schedule never fires again.

type BeforeScheduleFn = NonNullable<
  NonNullable<NonNullable<TaskConfig['schedule']>[number]['hooks']>['beforeSchedule']
>

/** Jobs of one task that are still `processing` but have not been updated since the cutoff. */
export const stalledJobsWhere = ({
  now,
  queue,
  stalledAfterMs = STALLED_AFTER_MS,
  taskSlug,
}: {
  now: number
  queue?: string
  stalledAfterMs?: number
  taskSlug: string
}): Where => {
  const cutoff = new Date(now - stalledAfterMs).toISOString()

  return {
    and: [
      { taskSlug: { equals: taskSlug } },
      ...(queue ? [{ queue: { equals: queue } }] : []),
      { processing: { equals: true } },
      { completedAt: { exists: false } },
      { hasError: { not_equals: true } },
      { updatedAt: { less_than: cutoff } },
    ],
  }
}

/**
 * Marks a stalled job as failed, the way Payload marks a job that ran out of retries: it is no
 * longer runnable or active, so it neither blocks its schedule nor runs again.
 */
export const stalledJobUpdate = (stalledAfterMs = STALLED_AFTER_MS, reason?: string) => ({
  error: {
    message:
      reason ??
      `The job was still processing ${Math.round(stalledAfterMs / 60_000)} minutes after its last update, so its worker most likely stopped. Marked failed.`,
  },
  hasError: true,
  processing: false,
})

/** Marks the stalled jobs of one task as failed and returns how many there were. */
export const releaseStalledJobs = async ({
  now = Date.now(),
  queue,
  reason,
  req,
  stalledAfterMs = STALLED_AFTER_MS,
  taskSlug,
}: {
  now?: number
  queue?: string
  /** Error message for the released jobs; defaults to the "N minutes after its last update" one. */
  reason?: string
  req: PayloadRequest
  stalledAfterMs?: number
  taskSlug: string
}): Promise<number> => {
  const { docs } = await req.payload.update({
    collection: 'payload-jobs',
    data: stalledJobUpdate(stalledAfterMs, reason) as never,
    depth: 0,
    disableTransaction: true,
    overrideAccess: true,
    select: { taskSlug: true },
    where: stalledJobsWhere({ now, queue, stalledAfterMs, taskSlug }),
  })

  if (docs.length > 0) {
    req.payload.logger.warn(
      `[media-queue] Marked ${docs.length} stalled ${taskSlug} job(s) as failed: ${docs.map((doc) => String(doc.id)).join(', ')}`,
    )
  }

  return docs.length
}

/**
 * beforeSchedule hook for a scheduled task: first marks its own runs that stalled as failed, then
 * applies Payload's default rule (one runnable or active run per task and queue). Without this a
 * single killed run would stop the schedule for good. Exported for the project's own tasks.
 */
export const releaseStalledRunsBeforeSchedule: BeforeScheduleFn = async (args) => {
  const taskSlug = args.queueable.taskConfig?.slug
  if (taskSlug) {
    try {
      await releaseStalledJobs({
        queue: args.queueable.scheduleConfig.queue,
        req: args.req,
        taskSlug,
      })
    } catch (error) {
      // Never block the schedule on this cleanup; the default rule below still applies.
      args.req.payload.logger.error({
        err: error,
        msg: `[media-queue] Could not release stalled ${taskSlug} jobs`,
      })
    }
  }

  return args.defaultBeforeSchedule(args)
}
