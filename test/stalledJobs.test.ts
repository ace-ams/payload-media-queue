import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  releaseStalledJobs,
  releaseStalledRunsBeforeSchedule,
  stalledJobsWhere,
  stalledJobUpdate,
} from '../src/stalled/stalledJobs.js'
import { STALLED_AFTER_MS as STALLED_JOB_AFTER_MS } from '../src/defaults.js'

const now = Date.parse('2026-12-02T12:00:00.000Z')

type UpdateArgs = { collection: string; data: Record<string, unknown>; where: unknown }

const fakeReq = ({ fail = false, releasedIds = [] as string[] } = {}) => {
  const updates: UpdateArgs[] = []
  const warnings: string[] = []
  const errors: unknown[] = []
  const req = {
    payload: {
      logger: {
        error: (entry: unknown) => errors.push(entry),
        warn: (message: string) => warnings.push(message),
      },
      update: async (args: UpdateArgs) => {
        updates.push(args)
        if (fail) throw new Error('database unavailable')
        return { docs: releasedIds.map((id) => ({ id })), errors: [] }
      },
    },
  }
  return { errors, req, updates, warnings }
}

type HookArgs = Parameters<typeof releaseStalledRunsBeforeSchedule>[0]

const hookArgs = (req: unknown, taskSlug?: string) => {
  const defaultCalls: HookArgs[] = []
  const args = {
    defaultBeforeSchedule: async (received: HookArgs) => {
      defaultCalls.push(received)
      return { input: {}, shouldSchedule: true }
    },
    jobStats: {},
    queueable: {
      scheduleConfig: { cron: '*/10 * * * *', queue: 'maintenance' },
      taskConfig: taskSlug ? { slug: taskSlug } : undefined,
    },
    req,
  } as unknown as HookArgs
  return { args, defaultCalls }
}

test('a job counts as stalled 30 minutes after its last update', () => {
  assert.equal(STALLED_JOB_AFTER_MS, 30 * 60_000)
})

test('selects only jobs of the task that are still processing since before the cutoff', () => {
  assert.deepEqual(
    stalledJobsWhere({ now, queue: 'maintenance', taskSlug: 'requeueStalledMedia' }),
    {
      and: [
        { taskSlug: { equals: 'requeueStalledMedia' } },
        { queue: { equals: 'maintenance' } },
        { processing: { equals: true } },
        { completedAt: { exists: false } },
        { hasError: { not_equals: true } },
        { updatedAt: { less_than: '2026-12-02T11:30:00.000Z' } },
      ],
    },
  )
})

test('leaves out the queue filter when no queue is given and honours a custom threshold', () => {
  assert.deepEqual(
    stalledJobsWhere({ now, stalledAfterMs: 60_000, taskSlug: 'processMediaImage' }),
    {
      and: [
        { taskSlug: { equals: 'processMediaImage' } },
        { processing: { equals: true } },
        { completedAt: { exists: false } },
        { hasError: { not_equals: true } },
        { updatedAt: { less_than: '2026-12-02T11:59:00.000Z' } },
      ],
    },
  )
})

test('marks a stalled job failed so it is no longer runnable or active', () => {
  const update = stalledJobUpdate()
  assert.equal(update.processing, false)
  assert.equal(update.hasError, true)
  assert.match(update.error.message, /30 minutes/)
})

test('releaseStalledJobs updates the stalled jobs and logs which ones it released', async () => {
  const { req, updates, warnings } = fakeReq({ releasedIds: ['job-1', 'job-2'] })

  const released = await releaseStalledJobs({
    now,
    queue: 'media-processing',
    req: req as never,
    taskSlug: 'processMediaImage',
  })

  assert.equal(released, 2)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].collection, 'payload-jobs')
  assert.deepEqual(
    updates[0].where,
    stalledJobsWhere({ now, queue: 'media-processing', taskSlug: 'processMediaImage' }),
  )
  assert.deepEqual(updates[0].data, stalledJobUpdate())
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /2 stalled processMediaImage job\(s\).*job-1, job-2/)
})

test('releaseStalledJobs stays quiet when nothing stalled', async () => {
  const { req, warnings } = fakeReq()
  assert.equal(
    await releaseStalledJobs({ now, req: req as never, taskSlug: 'cleanupCompletedJobs' }),
    0,
  )
  assert.deepEqual(warnings, [])
})

test('beforeSchedule releases its own stalled runs before the default rule decides', async () => {
  const { req, updates } = fakeReq({ releasedIds: ['stuck-run'] })
  const { args, defaultCalls } = hookArgs(req, 'requeueStalledMedia')

  const result = await releaseStalledRunsBeforeSchedule(args)

  assert.deepEqual(result, { input: {}, shouldSchedule: true })
  assert.equal(updates.length, 1)
  const where = updates[0].where as { and: unknown[] }
  assert.deepEqual(where.and.slice(0, 3), [
    { taskSlug: { equals: 'requeueStalledMedia' } },
    { queue: { equals: 'maintenance' } },
    { processing: { equals: true } },
  ])
  assert.equal(defaultCalls.length, 1)
  assert.equal(defaultCalls[0], args)
})

test('beforeSchedule still applies the default rule when releasing fails', async () => {
  const { errors, req } = fakeReq({ fail: true })
  const { args, defaultCalls } = hookArgs(req, 'cleanupCompletedJobs')

  const result = await releaseStalledRunsBeforeSchedule(args)

  assert.deepEqual(result, { input: {}, shouldSchedule: true })
  assert.equal(errors.length, 1)
  assert.equal(defaultCalls.length, 1)
})

test('beforeSchedule without a task only applies the default rule', async () => {
  const { req, updates } = fakeReq()
  const { args, defaultCalls } = hookArgs(req)

  await releaseStalledRunsBeforeSchedule(args)

  assert.equal(updates.length, 0)
  assert.equal(defaultCalls.length, 1)
})

test('both maintenance schedules release their own stalled runs before scheduling', async () => {
  const { cleanupJobsTask } = await import('../src/tasks/cleanupJobs.js')
  const { requeueStalledMediaTask } = await import('../src/tasks/requeueStalledMedia.js')
  const queues = { maintenance: 'maintenance', media: 'media-processing' }
  const tasks = [
    cleanupJobsTask({ cleanup: { cron: '0 * * * *', retentionMs: 1 }, queues }),
    requeueStalledMediaTask({
      queues,
      watchdog: { batchSize: 1, cron: '*/10 * * * *', maxRecoveries: 3, stalledAfterMs: 1 },
    }),
  ]
  for (const task of tasks) {
    assert.equal(task.schedule?.[0].hooks?.beforeSchedule, releaseStalledRunsBeforeSchedule)
    assert.equal(task.schedule?.[0].queue, 'maintenance')
  }
})
