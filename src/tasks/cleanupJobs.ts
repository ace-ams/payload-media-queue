import type { TaskConfig } from 'payload'

import type { ResolvedOptions } from '../types.js'

import { CLEANUP_JOBS_TASK } from '../defaults.js'
import { releaseStalledRunsBeforeSchedule } from '../stalled/stalledJobs.js'
import { reportTaskError } from './reportTaskError.js'

/** Deletes completed jobs older than `retentionMs` (the plugin keeps completed jobs for insight). */
export const cleanupJobsTask = (
  options: Pick<ResolvedOptions, 'onTaskError' | 'queues'> & {
    cleanup: Exclude<ResolvedOptions['cleanup'], false>
  },
): TaskConfig<{ input: Record<string, never>; output: { deleted: number } }> => ({
  slug: CLEANUP_JOBS_TASK,
  handler: async ({ req }) => {
    try {
      const cutoff = new Date(Date.now() - options.cleanup.retentionMs).toISOString()
      const result = await req.payload.delete({
        collection: 'payload-jobs',
        overrideAccess: true,
        where: { completedAt: { less_than: cutoff } },
      })
      return { output: { deleted: result.docs.length } }
    } catch (error) {
      await reportTaskError(options.onTaskError, { error, req, taskSlug: CLEANUP_JOBS_TASK })
      throw error
    }
  },
  inputSchema: [],
  outputSchema: [{ name: 'deleted', type: 'number', required: true }],
  schedule: [
    {
      cron: options.cleanup.cron,
      // A run killed mid-run (deploy, restart) would otherwise stop this schedule for good.
      hooks: { beforeSchedule: releaseStalledRunsBeforeSchedule },
      queue: options.queues.maintenance,
    },
  ],
})
