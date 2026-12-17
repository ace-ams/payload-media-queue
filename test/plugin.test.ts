import type { CollectionConfig, Config, ImageSize } from 'payload'

import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  CLEANUP_JOBS_TASK,
  defaultProcessedFilename,
  getCollectionOptions,
  mediaQueue,
  PROCESS_MEDIA_TASK,
  REQUEUE_STALLED_MEDIA_TASK,
} from '../src/index.js'
import { markQueuedHook, PROCESSING_CONTEXT_KEY, queueProcessingHook } from '../src/hooks.js'

const size = (name: string, width: number, extra: Partial<ImageSize> = {}): ImageSize => ({
  name,
  width,
  ...extra,
})

const media = (): CollectionConfig => ({
  slug: 'media',
  fields: [{ name: 'alt', type: 'text' }],
  upload: { imageSizes: [size('thumbnail', 400), size('hero', 2560)] },
})

const baseConfig = (extra: Partial<Config> = {}): Config =>
  ({
    collections: [media(), { slug: 'pages', fields: [] }],
    sharp: (() => {}) as never,
    ...extra,
  }) as Config

const getMedia = (config: Config) => config.collections!.find((c) => c.slug === 'media')!

test('adds the processing fields, hooks, endpoint and status component', () => {
  const config = mediaQueue({ collections: { media: true }, isWorker: false })(baseConfig())
  const collection = getMedia(config)

  const names = collection.fields.map((field) => ('name' in field ? field.name : undefined))
  assert.ok(names.includes('alt'))
  assert.ok(names.includes('processingStatus'))
  assert.ok(names.includes('processingRecoveries'))
  assert.equal(collection.hooks?.beforeChange?.length, 1)
  assert.equal(collection.hooks?.afterChange?.length, 1)
  assert.ok(Array.isArray(collection.endpoints))
  assert.equal((collection.endpoints as { path: string }[])[0].path, '/image-sizes')
  assert.deepEqual(collection.admin?.components?.edit?.beforeDocumentControls, [
    '@ace-ams/payload-media-queue/client#MediaProcessingStatus',
  ])
  // Other collections stay untouched.
  assert.deepEqual(config.collections![1], { slug: 'pages', fields: [] })
})

test('switches sharp off outside the worker and keeps it in the worker', () => {
  assert.equal(
    mediaQueue({ collections: { media: true }, isWorker: false })(baseConfig()).sharp,
    undefined,
  )
  assert.ok(mediaQueue({ collections: { media: true }, isWorker: true })(baseConfig()).sharp)
})

test('inline mode keeps Payload behaviour: sharp, no hooks, no tasks', () => {
  const config = mediaQueue({ collections: { media: true }, isWorker: false, mode: 'inline' })(
    baseConfig(),
  )
  assert.ok(config.sharp)
  assert.equal(getMedia(config).hooks, undefined)
  assert.equal(config.jobs, undefined)
})

test('registers the tasks next to the project tasks and locks the run endpoint', () => {
  const ownTask = { slug: 'importStock', handler: async () => ({ output: {} }) }
  const config = mediaQueue({ collections: { media: true }, isWorker: false })(
    baseConfig({ jobs: { tasks: [ownTask as never] } }),
  )
  assert.deepEqual(
    config.jobs?.tasks?.map((task) => task.slug),
    ['importStock', PROCESS_MEDIA_TASK, CLEANUP_JOBS_TASK, REQUEUE_STALLED_MEDIA_TASK],
  )
  assert.equal(config.jobs?.deleteJobOnComplete, false)
  assert.equal(config.jobs?.access?.run?.({} as never), false)
})

test('keeps the project access.run and drops maintenance tasks when disabled', () => {
  const run = () => true
  const config = mediaQueue({
    cleanup: false,
    collections: { media: true },
    isWorker: false,
    watchdog: false,
  })(baseConfig({ jobs: { access: { run }, tasks: [] } }))
  assert.equal(config.jobs?.access?.run, run)
  assert.deepEqual(
    config.jobs?.tasks?.map((task) => task.slug),
    [PROCESS_MEDIA_TASK],
  )
  assert.equal(config.jobs?.deleteJobOnComplete, true)
})

test('imageSizes: an array replaces, a function adapts, defaultFormatOptions fills gaps', () => {
  const avif = { format: 'avif' as const, options: { quality: 80 } }
  const webp = { format: 'webp' as const }

  const replaced = getMedia(
    mediaQueue({ collections: { media: { imageSizes: [size('only', 100)] } }, isWorker: false })(
      baseConfig(),
    ),
  )
  assert.deepEqual(
    (replaced.upload as { imageSizes: ImageSize[] }).imageSizes.map((s) => s.name),
    ['only'],
  )

  const adapted = getMedia(
    mediaQueue({
      collections: {
        media: {
          imageSizes: (sizes) => [
            ...sizes.filter((s) => s.name !== 'hero'),
            size('card', 768, { formatOptions: webp }),
          ],
        },
      },
      defaultFormatOptions: avif,
      isWorker: false,
    })(baseConfig()),
  )
  const sizes = (adapted.upload as { imageSizes: ImageSize[] }).imageSizes
  assert.deepEqual(
    sizes.map((s) => [s.name, s.formatOptions?.format]),
    [
      ['thumbnail', 'avif'],
      ['card', 'webp'],
    ],
  )
})

test('the image-sizes endpoint describes the configured sizes', async () => {
  const collection = getMedia(
    mediaQueue({
      collections: { media: true },
      defaultFormatOptions: { format: 'avif' },
      isWorker: false,
    })(baseConfig()),
  )
  const endpoint = (collection.endpoints as unknown as { handler: () => Response }[])[0]
  assert.deepEqual(await endpoint.handler().json(), [
    { format: 'avif', name: 'thumbnail', width: 400 },
    { format: 'avif', name: 'hero', width: 2560 },
  ])
})

test('stores the resolved options for the tasks and the worker', () => {
  const getOriginal = async () => ({ data: Buffer.from('') })
  const config = mediaQueue({
    collections: { media: { filename: false, getOriginal, mimeTypes: ['image/png'] } },
    isWorker: false,
    queues: { media: 'images' },
  })(baseConfig())
  const options = getCollectionOptions(config as never, 'media')
  assert.equal(options.getOriginal, getOriginal)
  assert.equal(options.filename, false)
  assert.deepEqual(options.mimeTypes, ['image/png'])
})

test('fails fast on an unknown or non-upload collection and on a clashing task slug', () => {
  assert.throws(
    () => mediaQueue({ collections: { nope: true } as never })(baseConfig()),
    /"nope" not found/,
  )
  assert.throws(
    () => mediaQueue({ collections: { pages: true } as never })(baseConfig()),
    /not an upload collection/,
  )
  assert.throws(
    () =>
      mediaQueue({ collections: { media: true }, isWorker: false })(
        baseConfig({ jobs: { tasks: [{ slug: PROCESS_MEDIA_TASK } as never] } }),
      ),
    /already exists/,
  )
})

test('disabled leaves the config alone', () => {
  const config = baseConfig()
  const collectionsBefore = config.collections
  assert.equal(mediaQueue({ collections: { media: true }, disabled: true })(config), config)
  assert.equal(config.collections, collectionsBefore)
})

test('the hooks queue only new image files, and never the worker update itself', async () => {
  const resolved = {
    filename: false as const,
    getOriginal: async () => ({ data: Buffer.from('') }),
    mimeTypes: ['image/jpeg'],
    slug: 'media' as never,
  }
  const queued: unknown[] = []
  const req = (file?: { mimetype: string }, context: Record<string, unknown> = {}) =>
    ({
      context,
      file,
      payload: {
        jobs: { queue: async (args: unknown) => queued.push(args) },
        logger: { info: () => {} },
      },
    }) as never

  const before = markQueuedHook(resolved)
  const after = queueProcessingHook(resolved, { queues: { media: 'm' } } as never)

  const marked = (await before({
    data: { alt: 'x' },
    req: req({ mimetype: 'image/jpeg' }),
  } as never)) as Record<string, unknown>
  assert.equal(marked.processingStatus, 'queued')
  assert.equal(marked.processingRecoveries, 0)

  await after({
    doc: { id: 7 },
    operation: 'create',
    req: req({ mimetype: 'image/jpeg' }),
  } as never)
  await after({ doc: { id: 8 }, operation: 'update', req: req() } as never)
  await after({
    doc: { id: 9 },
    operation: 'create',
    req: req({ mimetype: 'application/pdf' }),
  } as never)
  await after({
    doc: { id: 10 },
    operation: 'update',
    req: req({ mimetype: 'image/jpeg' }, { [PROCESSING_CONTEXT_KEY]: true }),
  } as never)

  assert.equal(queued.length, 1)
  assert.deepEqual((queued[0] as { input: unknown }).input, { collection: 'media', docId: '7' })
  assert.equal((queued[0] as { queue: string }).queue, 'm')
})

test('the processed original gets the doc id appended once', () => {
  const doc = { id: 'abc' }
  assert.equal(defaultProcessedFilename({ doc, filename: 'photo.jpg' }), 'photo-abc.jpg')
  assert.equal(defaultProcessedFilename({ doc, filename: 'photo-abc.jpg' }), 'photo-abc.jpg')
})
