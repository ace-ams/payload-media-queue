import type { PayloadRequest, TaskConfig } from 'payload'

import type { ResolvedOptions } from '../types.js'

import {
  MAX_PROCESSING_RECOVERIES,
  PROCESS_MEDIA_TASK,
  REQUEUE_STALLED_MEDIA_TASK,
  STALLED_AFTER_MS,
  STALLED_MEDIA_BATCH_SIZE,
} from '../defaults.js'
import { releaseStalledJobs, releaseStalledRunsBeforeSchedule } from '../stalled/stalledJobs.js'
import {
  decideStalledMedia,
  stalledMediaUpdate,
  stalledMediaWhere,
} from '../stalled/stalledMedia.js'
import { getMediaQueueOptions } from '../store.js'
import { reportTaskError } from './reportTaskError.js'

export type RequeueResult = { failed: number; requeued: number }

/**
 * Puts media docs that stalled in `processing` back in the queue (or marks them `failed` after
 * repeated stalls), in every collection of the plugin, then marks the processing jobs that died
 * with their worker as failed. Shared by the watchdog task and the worker's startup recovery,
 * which passes a shorter `stalledAfterMs`.
 */
export const requeueStalledMedia = async ({
  jobsReason,
  now = Date.now(),
  req,
  stalledAfterMs,
}: {
  jobsReason?: string
  now?: number
  req: PayloadRequest
  stalledAfterMs?: number
}): Promise<RequeueResult> => {
  const options = getMediaQueueOptions(req.payload)
  const watchdog = options.watchdog || undefined
  const after = stalledAfterMs ?? watchdog?.stalledAfterMs ?? STALLED_AFTER_MS
  const maxRecoveries = watchdog?.maxRecoveries ?? MAX_PROCESSING_RECOVERIES
  const result: RequeueResult = { failed: 0, requeued: 0 }

  for (const { slug } of options.collections) {
    const { docs } = await req.payload.find({
      collection: slug as never,
      depth: 0,
      limit: watchdog?.batchSize ?? STALLED_MEDIA_BATCH_SIZE,
      overrideAccess: true,
      pagination: false,
      select: { processingRecoveries: true, processingStartedAt: true, updatedAt: true } as never,
      sort: 'processingStartedAt',
      where: stalledMediaWhere(now, after),
    })

    for (const media of docs as unknown as ({ id: number | string } & Parameters<
      typeof decideStalledMedia
    >[0])[]) {
      const decision = decideStalledMedia(media, now, { maxRecoveries, stalledAfterMs: after })
      if (decision.action === 'wait') continue

      const docId = String(media.id)
      // Only touch the doc while it is still `processing`, in case its job finished meanwhile.
      const { docs: updated } = await req.payload.update({
        collection: slug as never,
        data: stalledMediaUpdate(decision, now) as never,
        depth: 0,
        disableTransaction: true,
        overrideAccess: true,
        select: { processingStatus: true } as never,
        where: {
          and: [{ id: { equals: docId } }, { processingStatus: { equals: 'processing' } }],
        },
      })
      if (updated.length === 0) continue

      if (decision.action === 'fail') {
        result.failed += 1
        await reportTaskError(options.onTaskError, {
          error: new Error(
            `${slug} ${docId} stalled in processing again after ${decision.recoveries} requeues; marked failed`,
          ),
          req,
          taskSlug: REQUEUE_STALLED_MEDIA_TASK,
        })
        continue
      }

      await req.payload.jobs.queue({
        input: { collection: slug, docId },
        queue: options.queues.media,
        task: PROCESS_MEDIA_TASK as never,
      })
      result.requeued += 1
      req.payload.logger.warn(
        `[media-queue] ${slug} ${docId} was stuck in processing; requeued (recovery ${decision.recoveries})`,
      )
    }
  }

  // The job docs of the stalled runs stay `processing: true` forever; mark them failed so the
  // jobs list shows what happened. The media docs above already got a new job.
  await releaseStalledJobs({
    now,
    queue: options.queues.media,
    reason: jobsReason,
    req,
    stalledAfterMs: after,
    taskSlug: PROCESS_MEDIA_TASK,
  })

  return result
}

/** Watchdog: requeues media whose job died with its worker. */
export const requeueStalledMediaTask = (
  options: Pick<ResolvedOptions, 'onTaskError' | 'queues'> & {
    watchdog: Exclude<ResolvedOptions['watchdog'], false>
  },
): TaskConfig<{ input: Record<string, never>; output: RequeueResult }> => ({
  slug: REQUEUE_STALLED_MEDIA_TASK,
  handler: async ({ req }) => {
    try {
      return { output: await requeueStalledMedia({ req }) }
    } catch (error) {
      await reportTaskError(options.onTaskError, {
        error,
        req,
        taskSlug: REQUEUE_STALLED_MEDIA_TASK,
      })
      throw error
    }
  },
  inputSchema: [],
  outputSchema: [
    { name: 'requeued', type: 'number', required: true },
    { name: 'failed', type: 'number', required: true },
  ],
  schedule: [
    {
      cron: options.watchdog.cron,
      hooks: { beforeSchedule: releaseStalledRunsBeforeSchedule },
      queue: options.queues.maintenance,
    },
  ],
})
