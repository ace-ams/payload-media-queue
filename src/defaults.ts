// Defaults shared by the plugin, the tasks and the worker. Kept free of Payload runtime imports.

export const PLUGIN_KEY = 'aceMediaQueue'

export const PROCESS_MEDIA_TASK = 'processMediaImage'
export const CLEANUP_JOBS_TASK = 'cleanupCompletedJobs'
export const REQUEUE_STALLED_MEDIA_TASK = 'requeueStalledMedia'

export const DEFAULT_MEDIA_QUEUE = 'media-processing'
export const DEFAULT_MAINTENANCE_QUEUE = 'maintenance'

/** The env var that marks a process as the queue worker (set by the `jobs:worker` script). */
export const WORKER_ENV_VAR = 'PAYLOAD_JOBS_WORKER'

export const DEFAULT_TRANSFORMABLE_MIME_TYPES = [
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'image/webp',
]

// An image takes 15-60 s on a 1 vCPU worker, and a failing job retries 3 times with
// 10 s / 20 s / 40 s backoff. Something still `processing` after 30 minutes died with its worker.
export const STALLED_AFTER_MS = 30 * 60 * 1000

/** How often one media doc may be requeued after a stall before it is marked `failed`. */
export const MAX_PROCESSING_RECOVERIES = 3

/** Media docs handled per watchdog run, so one run stays short even after a large incident. */
export const STALLED_MEDIA_BATCH_SIZE = 50

export const COMPLETED_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const CLEANUP_CRON = '0 * * * *'
export const WATCHDOG_CRON = '*/10 * * * *'

// How often the worker looks for work.
export const WORKER_TICK_INTERVAL_MS = 10_000

// DigitalOcean App Platform sends SIGTERM and kills the container 120 s later
// (termination.grace_period_seconds, default 120). Wait less than that for the running job.
export const WORKER_SHUTDOWN_MAX_WAIT_MS = 90_000

// There is one worker, so a job that was already `processing` when this worker started belongs to
// a worker that is gone. During a deploy the old container may still finish its last job, but it
// is killed at the latest 120 s after its SIGTERM. Waiting 5 minutes leaves a wide margin.
export const WORKER_STARTUP_RECOVERY_DELAY_MS = 5 * 60_000

export const PROCESSING_STATUSES = ['queued', 'processing', 'ready', 'failed'] as const
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number]
