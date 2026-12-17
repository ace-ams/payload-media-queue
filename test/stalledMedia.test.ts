import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  decideStalledMedia,
  stalledMediaUpdate,
  stalledMediaWhere,
} from '../src/stalled/stalledMedia.js'
import {
  MAX_PROCESSING_RECOVERIES,
  STALLED_AFTER_MS as STALLED_PROCESSING_AFTER_MS,
} from '../src/defaults.js'

const now = Date.parse('2026-12-02T12:00:00.000Z')
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString()

test('the stall threshold is far above the observed processing time of about 15 s per image', () => {
  assert.equal(STALLED_PROCESSING_AFTER_MS, 30 * 60_000)
  assert.equal(MAX_PROCESSING_RECOVERIES, 3)
})

test('waits while the job may still be running', () => {
  assert.deepEqual(decideStalledMedia({ processingStartedAt: minutesAgo(0) }, now), {
    action: 'wait',
  })
  assert.deepEqual(decideStalledMedia({ processingStartedAt: minutesAgo(29) }, now), {
    action: 'wait',
  })
})

test('waits on a start time in the future (clock skew between servers)', () => {
  assert.deepEqual(decideStalledMedia({ processingStartedAt: minutesAgo(-5) }, now), {
    action: 'wait',
  })
})

test('requeues a doc that has been processing for the threshold or longer', () => {
  assert.deepEqual(decideStalledMedia({ processingStartedAt: minutesAgo(30) }, now), {
    action: 'requeue',
    recoveries: 1,
  })
  assert.deepEqual(decideStalledMedia({ processingStartedAt: minutesAgo(60 * 24 * 60) }, now), {
    action: 'requeue',
    recoveries: 1,
  })
})

test('counts each recovery and gives up after the maximum', () => {
  const stalled = { processingStartedAt: minutesAgo(45) }

  assert.deepEqual(decideStalledMedia({ ...stalled, processingRecoveries: 1 }, now), {
    action: 'requeue',
    recoveries: 2,
  })
  assert.deepEqual(decideStalledMedia({ ...stalled, processingRecoveries: 2 }, now), {
    action: 'requeue',
    recoveries: 3,
  })
  assert.deepEqual(decideStalledMedia({ ...stalled, processingRecoveries: 3 }, now), {
    action: 'fail',
    recoveries: 3,
  })
  assert.deepEqual(decideStalledMedia({ ...stalled, processingRecoveries: 7 }, now), {
    action: 'fail',
    recoveries: 7,
  })
})

test('a poison image stops after a bounded number of requeues', () => {
  let recoveries: number | null = null
  let requeues = 0

  for (let run = 0; run < 100; run += 1) {
    const decision = decideStalledMedia(
      { processingStartedAt: minutesAgo(31), processingRecoveries: recoveries },
      now,
    )
    if (decision.action === 'fail') break
    assert.equal(decision.action, 'requeue')
    recoveries = decision.recoveries
    requeues += 1
  }

  assert.equal(requeues, MAX_PROCESSING_RECOVERIES)
})

test('treats a missing or invalid recovery count as zero', () => {
  for (const processingRecoveries of [undefined, null, Number.NaN, -2]) {
    assert.deepEqual(
      decideStalledMedia({ processingStartedAt: minutesAgo(31), processingRecoveries }, now),
      { action: 'requeue', recoveries: 1 },
    )
  }
})

test('falls back to updatedAt when the start time is missing', () => {
  assert.deepEqual(
    decideStalledMedia({ processingStartedAt: null, updatedAt: minutesAgo(10) }, now),
    { action: 'wait' },
  )
  assert.deepEqual(
    decideStalledMedia({ processingStartedAt: 'not a date', updatedAt: minutesAgo(40) }, now),
    { action: 'requeue', recoveries: 1 },
  )
})

test('counts a doc with no usable timestamp as stalled', () => {
  assert.deepEqual(decideStalledMedia({}, now), { action: 'requeue', recoveries: 1 })
})

test('honours custom thresholds', () => {
  assert.deepEqual(
    decideStalledMedia({ processingStartedAt: minutesAgo(6) }, now, { stalledAfterMs: 5 * 60_000 }),
    { action: 'requeue', recoveries: 1 },
  )
  assert.deepEqual(
    decideStalledMedia({ processingStartedAt: minutesAgo(6), processingRecoveries: 1 }, now, {
      maxRecoveries: 1,
    }),
    { action: 'wait' },
  )
  assert.deepEqual(
    decideStalledMedia({ processingStartedAt: minutesAgo(31), processingRecoveries: 1 }, now, {
      maxRecoveries: 1,
    }),
    { action: 'fail', recoveries: 1 },
  )
})

test('a requeue puts the doc back in the queue with the new recovery count', () => {
  assert.deepEqual(stalledMediaUpdate({ action: 'requeue', recoveries: 2 }, now), {
    processingCompletedAt: null,
    processingError: null,
    processingQueuedAt: '2026-12-02T12:00:00.000Z',
    processingRecoveries: 2,
    processingStartedAt: null,
    processingStatus: 'queued',
  })
})

test('a failure marks the doc failed and keeps its recovery count', () => {
  const update = stalledMediaUpdate({ action: 'fail', recoveries: 3 }, now)

  assert.equal(update.processingStatus, 'failed')
  assert.equal(update.processingCompletedAt, '2026-12-02T12:00:00.000Z')
  assert.match(update.processingError, /4 times/)
  assert.equal('processingRecoveries' in update, false)
})

test('queries only processing docs that started or last changed before the cutoff', () => {
  assert.deepEqual(stalledMediaWhere(now), {
    and: [
      { processingStatus: { equals: 'processing' } },
      {
        or: [
          { processingStartedAt: { less_than: '2026-12-02T11:30:00.000Z' } },
          { updatedAt: { less_than: '2026-12-02T11:30:00.000Z' } },
        ],
      },
    ],
  })
})
