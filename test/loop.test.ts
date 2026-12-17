import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  nextTickDelay,
  settlesWithin,
  startJobsWorker,
  startupRecoveryDue,
} from '../src/worker/loop.js'
import { WORKER_SHUTDOWN_MAX_WAIT_MS, WORKER_STARTUP_RECOVERY_DELAY_MS } from '../src/defaults.js'

const bootTime = Date.parse('2026-12-04T20:44:00.000Z')

test('shutdown waits less than the 120 s DigitalOcean gives before killing the container', () => {
  assert.ok(WORKER_SHUTDOWN_MAX_WAIT_MS < 120_000)
})

test('startup recovery waits until the previous worker is surely gone', () => {
  assert.ok(WORKER_STARTUP_RECOVERY_DELAY_MS > 120_000)
  assert.equal(startupRecoveryDue(bootTime, bootTime), false)
  assert.equal(startupRecoveryDue(bootTime, bootTime + WORKER_STARTUP_RECOVERY_DELAY_MS - 1), false)
  assert.equal(startupRecoveryDue(bootTime, bootTime + WORKER_STARTUP_RECOVERY_DELAY_MS), true)
})

test('the next tick waits for the next interval slot', () => {
  assert.equal(nextTickDelay(0, 10_000), 10_000)
  assert.equal(nextTickDelay(3_000, 10_000), 7_000)
  assert.equal(nextTickDelay(25_000, 10_000), 5_000)
  assert.equal(nextTickDelay(-5, 10_000), 10_000)
})

test('settlesWithin tells whether a promise settled in time', async () => {
  assert.equal(await settlesWithin(Promise.resolve(), 50), true)
  assert.equal(await settlesWithin(Promise.reject(new Error('boom')), 50), true)
  assert.equal(await settlesWithin(new Promise(() => {}), 10), false)
})

test('the worker never runs two ticks at once and stops after the running tick', async () => {
  let running = 0
  let maxRunning = 0
  let ticks = 0
  let release: (() => void) | undefined
  const worker = startJobsWorker({
    intervalMs: 1,
    onError: () => {},
    tick: async () => {
      running += 1
      ticks += 1
      maxRunning = Math.max(maxRunning, running)
      if (ticks === 3) await new Promise<void>((resolve) => (release = resolve))
      running -= 1
    },
  })

  while (!release) await new Promise((resolve) => setTimeout(resolve, 1))
  const stopped = worker.stop(1_000)
  release()

  assert.equal(await stopped, true)
  assert.equal(ticks, 3)
  assert.equal(maxRunning, 1)
})

test('stop gives up when the running tick takes too long', async () => {
  let started = false
  const worker = startJobsWorker({
    onError: () => {},
    tick: async () => {
      started = true
      await new Promise(() => {})
    },
  })
  while (!started) await new Promise((resolve) => setTimeout(resolve, 1))

  assert.equal(await worker.stop(10), false)
})

test('stop wakes a sleeping worker at once', async () => {
  let ticks = 0
  const worker = startJobsWorker({
    intervalMs: 60_000,
    onError: () => {},
    tick: async () => {
      ticks += 1
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 5))

  assert.equal(await worker.stop(100), true)
  assert.equal(ticks, 1)
})

test('a failing tick is reported and the worker keeps going', async () => {
  const errors: unknown[] = []
  let ticks = 0
  const worker = startJobsWorker({
    intervalMs: 1,
    onError: (error) => errors.push(error),
    tick: async () => {
      ticks += 1
      if (ticks === 1) throw new Error('database unavailable')
    },
  })
  while (ticks < 2) await new Promise((resolve) => setTimeout(resolve, 1))

  assert.equal(await worker.stop(100), true)
  assert.equal(errors.length, 1)
})
