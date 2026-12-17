import type { Where } from 'payload'

import { MAX_PROCESSING_RECOVERIES, STALLED_AFTER_MS } from '../defaults.js'

// Decision logic for the media watchdog. Kept free of Payload runtime imports for unit tests.

export type StalledMediaCandidate = {
  processingRecoveries?: null | number
  processingStartedAt?: null | string
  updatedAt?: null | string
}

export type StalledMediaDecision =
  | { action: 'fail'; recoveries: number }
  | { action: 'requeue'; recoveries: number }
  | { action: 'wait' }

const parseTime = (value?: null | string): number | undefined => {
  if (!value) return undefined
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? undefined : time
}

/**
 * Decides what to do with a media doc in `processing`:
 * - `wait`: it started less than `stalledAfterMs` ago, so its job may still be running.
 * - `requeue`: it stalled; put it back in the queue and count one more recovery.
 * - `fail`: it stalled again after `maxRecoveries` recoveries (a "poison" image); stop retrying.
 *
 * The age comes from `processingStartedAt`, or `updatedAt` when that is missing. A doc with no
 * usable timestamp at all counts as stalled, since nothing shows that a job is still running.
 */
export const decideStalledMedia = (
  media: StalledMediaCandidate,
  now: number,
  {
    maxRecoveries = MAX_PROCESSING_RECOVERIES,
    stalledAfterMs = STALLED_AFTER_MS,
  }: { maxRecoveries?: number; stalledAfterMs?: number } = {},
): StalledMediaDecision => {
  const startedAt = parseTime(media.processingStartedAt) ?? parseTime(media.updatedAt)
  if (startedAt !== undefined && now - startedAt < stalledAfterMs) return { action: 'wait' }

  const recoveries = Math.max(0, Math.floor(Number(media.processingRecoveries) || 0))
  if (recoveries >= maxRecoveries) return { action: 'fail', recoveries }

  return { action: 'requeue', recoveries: recoveries + 1 }
}

/** The media fields to write for a `requeue` or `fail` decision. */
export const stalledMediaUpdate = (
  decision: Exclude<StalledMediaDecision, { action: 'wait' }>,
  now: number,
) => {
  const timestamp = new Date(now).toISOString()

  if (decision.action === 'fail') {
    return {
      processingCompletedAt: timestamp,
      processingError: `Image processing stopped without finishing ${decision.recoveries + 1} times, so it is not retried again. Upload the image again to retry.`,
      processingStatus: 'failed' as const,
    }
  }

  return {
    processingCompletedAt: null,
    processingError: null,
    processingQueuedAt: timestamp,
    processingRecoveries: decision.recoveries,
    processingStartedAt: null,
    processingStatus: 'queued' as const,
  }
}

/** Media docs that may have stalled; `decideStalledMedia` makes the final call. */
export const stalledMediaWhere = (now: number, stalledAfterMs = STALLED_AFTER_MS): Where => {
  const cutoff = new Date(now - stalledAfterMs).toISOString()

  return {
    and: [
      { processingStatus: { equals: 'processing' } },
      {
        or: [{ processingStartedAt: { less_than: cutoff } }, { updatedAt: { less_than: cutoff } }],
      },
    ],
  }
}
