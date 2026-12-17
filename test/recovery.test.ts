import assert from 'node:assert/strict'
import { test } from 'vitest'

import { PLUGIN_KEY, WORKER_STARTUP_RECOVERY_DELAY_MS } from '../src/defaults.js'
import { mediaQueue } from '../src/index.js'
import { recoverJobsFromPreviousWorker } from '../src/worker/recovery.js'

const bootTime = Date.parse('2026-12-04T20:44:00.000Z')

test('startup recovery releases everything claimed before this worker started', async () => {
  const config = mediaQueue({
    collections: { media: true, images: true } as never,
    isWorker: true,
  })({
    collections: [
      { slug: 'media', fields: [], upload: true },
      { slug: 'images', fields: [], upload: true },
    ],
  } as never)

  const finds: { collection: string; where: unknown }[] = []
  const updates: { collection: string; data: Record<string, unknown>; where: unknown }[] = []
  const req = {
    payload: {
      config: { custom: { [PLUGIN_KEY]: config.custom![PLUGIN_KEY] } },
      find: async (args: (typeof finds)[number]) => {
        finds.push(args)
        return { docs: [] }
      },
      logger: { error: () => {}, warn: () => {} },
      update: async (args: (typeof updates)[number]) => {
        updates.push(args)
        return { docs: [] }
      },
    },
  }
  const now = bootTime + WORKER_STARTUP_RECOVERY_DELAY_MS

  const result = await recoverJobsFromPreviousWorker({
    bootTime,
    now,
    releaseTasks: ['importStock'],
    req: req as never,
  })

  assert.deepEqual(result, { media: { failed: 0, requeued: 0 }, released: 0 })
  const boot = new Date(bootTime).toISOString()
  // Docs in `processing` since before the boot, in every collection of the plugin.
  assert.deepEqual(
    finds.map((find) => find.collection),
    ['media', 'images'],
  )
  assert.match(JSON.stringify(finds[0].where), new RegExp(`"less_than":"${boot}"`))
  // Media jobs, both maintenance tasks and the project's own task, with the startup reason.
  const released = updates.map((update) => JSON.stringify(update.where))
  for (const slug of [
    'processMediaImage',
    'cleanupCompletedJobs',
    'requeueStalledMedia',
    'importStock',
  ]) {
    const index = released.findIndex((where) => where.includes(`"${slug}"`))
    assert.ok(index >= 0, slug)
    assert.match(released[index], new RegExp(`"less_than":"${boot}"`))
    assert.match(
      String((updates[index].data.error as { message: string }).message),
      /when the next worker started/,
    )
  }
})
