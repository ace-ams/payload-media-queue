import type { CollectionConfig, Config, Endpoint, JobsConfig, TaskConfig } from 'payload'

import type {
  CollectionQueueOptions,
  MediaQueueOptions,
  ResolvedCollectionOptions,
  ResolvedOptions,
} from './types.js'

import {
  CLEANUP_CRON,
  COMPLETED_JOB_RETENTION_MS,
  DEFAULT_MAINTENANCE_QUEUE,
  DEFAULT_MEDIA_QUEUE,
  DEFAULT_TRANSFORMABLE_MIME_TYPES,
  MAX_PROCESSING_RECOVERIES,
  PLUGIN_KEY,
  STALLED_AFTER_MS,
  STALLED_MEDIA_BATCH_SIZE,
  WATCHDOG_CRON,
  WORKER_ENV_VAR,
} from './defaults.js'
import { processingFields, PROCESSING_FIELD_NAMES } from './fields.js'
import { markQueuedHook, queueProcessingHook } from './hooks.js'
import { describeImageSizes, resolveImageSizes } from './imageSizes.js'
import { storageOriginal } from './storageOriginal.js'
import { cleanupJobsTask } from './tasks/cleanupJobs.js'
import { defaultProcessedFilename, processMediaTask } from './tasks/processMedia.js'
import { requeueStalledMediaTask } from './tasks/requeueStalledMedia.js'

export * from './defaults.js'
export { processingFields, PROCESSING_FIELD_NAMES } from './fields.js'
export { PROCESSING_CONTEXT_KEY } from './hooks.js'
export { describeImageSizes, type PublicImageSize, resolveImageSizes } from './imageSizes.js'
export { fetchOriginal } from './original.js'
export { storageOriginal } from './storageOriginal.js'
export {
  releaseStalledJobs,
  releaseStalledRunsBeforeSchedule,
  stalledJobsWhere,
  stalledJobUpdate,
} from './stalled/stalledJobs.js'
export {
  decideStalledMedia,
  stalledMediaUpdate,
  stalledMediaWhere,
} from './stalled/stalledMedia.js'
export { getCollectionOptions, getMediaQueueOptions } from './store.js'
export { defaultProcessedFilename } from './tasks/processMedia.js'
export { requeueStalledMedia } from './tasks/requeueStalledMedia.js'
export type * from './types.js'

const STATUS_COMPONENT = '@ace-ams/payload-media-queue/client#MediaProcessingStatus'

const resolveOptions = (options: MediaQueueOptions): ResolvedOptions => {
  const collections = Object.entries(options.collections)
    .filter(([, value]) => Boolean(value))
    .map(([slug, value]): ResolvedCollectionOptions => {
      const own: CollectionQueueOptions = value === true || !value ? {} : value
      return {
        slug: slug as ResolvedCollectionOptions['slug'],
        defaultFormatOptions: own.defaultFormatOptions ?? options.defaultFormatOptions,
        filename: own.filename === false ? false : (own.filename ?? defaultProcessedFilename),
        getOriginal: own.getOriginal ?? options.getOriginal ?? storageOriginal,
        mimeTypes: own.mimeTypes ?? DEFAULT_TRANSFORMABLE_MIME_TYPES,
      }
    })

  return {
    cleanup:
      options.cleanup === false
        ? false
        : {
            cron: options.cleanup?.cron ?? CLEANUP_CRON,
            retentionMs: options.cleanup?.retentionMs ?? COMPLETED_JOB_RETENTION_MS,
          },
    collections,
    isWorker: options.isWorker ?? process.env[WORKER_ENV_VAR] === 'true',
    mode: options.mode ?? 'queue',
    onTaskError: options.onTaskError,
    queues: {
      maintenance: options.queues?.maintenance ?? DEFAULT_MAINTENANCE_QUEUE,
      media: options.queues?.media ?? DEFAULT_MEDIA_QUEUE,
    },
    watchdog:
      options.watchdog === false
        ? false
        : {
            batchSize: options.watchdog?.batchSize ?? STALLED_MEDIA_BATCH_SIZE,
            cron: options.watchdog?.cron ?? WATCHDOG_CRON,
            maxRecoveries: options.watchdog?.maxRecoveries ?? MAX_PROCESSING_RECOVERIES,
            stalledAfterMs: options.watchdog?.stalledAfterMs ?? STALLED_AFTER_MS,
          },
  }
}

const enhanceCollection = (
  collection: CollectionConfig,
  own: CollectionQueueOptions,
  resolved: ResolvedCollectionOptions,
  options: MediaQueueOptions,
  plugin: ResolvedOptions,
): CollectionConfig => {
  if (!collection.upload) {
    throw new Error(
      `[payload-media-queue] Collection "${collection.slug}" is not an upload collection.`,
    )
  }

  const upload = typeof collection.upload === 'object' ? collection.upload : {}
  const imageSizes = resolveImageSizes({
    current: upload.imageSizes,
    defaultFormatOptions: resolved.defaultFormatOptions,
    option: own.imageSizes,
  })

  const existingNames = new Set(
    (collection.fields ?? []).flatMap((field) => ('name' in field ? [field.name] : [])),
  )
  const fields = processingFields().filter(
    (field) => !('name' in field) || !existingNames.has(field.name),
  )

  const endpoints: Endpoint[] =
    options.exposeImageSizes === false
      ? []
      : [
          {
            handler: () => Response.json(describeImageSizes(imageSizes)),
            method: 'get',
            path: '/image-sizes',
          },
        ]

  const queue = plugin.mode === 'queue'
  const beforeDocumentControls = collection.admin?.components?.edit?.beforeDocumentControls ?? []

  return {
    ...collection,
    admin:
      queue && options.statusComponent !== false
        ? {
            ...collection.admin,
            components: {
              ...collection.admin?.components,
              edit: {
                ...collection.admin?.components?.edit,
                beforeDocumentControls: [...beforeDocumentControls, STATUS_COMPONENT],
              },
            },
          }
        : collection.admin,
    endpoints:
      collection.endpoints === false ? false : [...endpoints, ...(collection.endpoints ?? [])],
    fields: [...(collection.fields ?? []), ...fields],
    hooks: queue
      ? {
          ...collection.hooks,
          afterChange: [
            ...(collection.hooks?.afterChange ?? []),
            queueProcessingHook(resolved, plugin),
          ],
          beforeChange: [...(collection.hooks?.beforeChange ?? []), markQueuedHook(resolved)],
        }
      : collection.hooks,
    upload: { ...upload, imageSizes },
  }
}

const mergeJobs = (
  jobs: JobsConfig | undefined,
  tasks: TaskConfig[],
  options: MediaQueueOptions,
): JobsConfig => {
  const existing = jobs?.tasks ?? []
  const clash = tasks.find((task) => existing.some((other) => other.slug === task.slug))
  if (clash) {
    throw new Error(
      `[payload-media-queue] A task with slug "${clash.slug}" already exists. Remove it from jobs.tasks; the plugin registers it.`,
    )
  }

  const showInAdmin = options.showJobsInAdmin
  const ownOverrides = jobs?.jobsCollectionOverrides

  return {
    ...jobs,
    // Completed jobs are kept (and removed by the cleanup task) so failures stay visible.
    deleteJobOnComplete: jobs?.deleteJobOnComplete ?? options.cleanup === false,
    access: {
      ...jobs?.access,
      run: jobs?.access?.run ?? (options.lockRunEndpoint === false ? undefined : () => false),
    },
    jobsCollectionOverrides: showInAdmin
      ? (args) => {
          const collection = ownOverrides ? ownOverrides(args) : args.defaultJobsCollection
          return {
            ...collection,
            admin: {
              ...collection.admin,
              group: typeof showInAdmin === 'object' ? showInAdmin.group : collection.admin?.group,
              hidden: false,
            },
          }
        }
      : ownOverrides,
    tasks: [...existing, ...tasks],
  }
}

/**
 * Generates image sizes in a queue worker instead of during the upload request.
 *
 * @example
 * plugins: [mediaQueue({ collections: { media: true } })]
 */
export const mediaQueue =
  (options: MediaQueueOptions) =>
  (config: Config): Config => {
    if (options.disabled) return config

    const resolved = resolveOptions(options)
    const collections = config.collections ?? []

    for (const { slug } of resolved.collections) {
      if (!collections.some((collection) => collection.slug === slug)) {
        throw new Error(
          `[payload-media-queue] Collection "${slug}" not found. Register it before the plugin runs.`,
        )
      }
    }

    config.collections = collections.map((collection) => {
      const entry = resolved.collections.find((candidate) => candidate.slug === collection.slug)
      if (!entry) return collection
      const own = options.collections[entry.slug]
      return enhanceCollection(
        collection,
        own === true || !own ? {} : own,
        entry,
        options,
        resolved,
      )
    })

    if (resolved.mode === 'queue') {
      // Outside the worker, Payload then skips the image sizes and only stores the original.
      if (!resolved.isWorker) config.sharp = undefined

      const tasks: TaskConfig[] = [
        processMediaTask({
          onTaskError: resolved.onTaskError,
          retries: options.retries,
        }) as unknown as TaskConfig,
      ]
      if (resolved.cleanup) {
        tasks.push(
          cleanupJobsTask({ ...resolved, cleanup: resolved.cleanup }) as unknown as TaskConfig,
        )
      }
      if (resolved.watchdog) {
        tasks.push(
          requeueStalledMediaTask({
            ...resolved,
            watchdog: resolved.watchdog,
          }) as unknown as TaskConfig,
        )
      }
      config.jobs = mergeJobs(config.jobs, tasks, options)
    }

    config.custom = { ...config.custom, [PLUGIN_KEY]: resolved }

    return config
  }

export default mediaQueue
