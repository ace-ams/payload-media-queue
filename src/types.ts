import type {
  CollectionConfig,
  CollectionSlug,
  ImageSize,
  ImageUploadFormatOptions,
  PayloadRequest,
  TaskConfig,
} from 'payload'

export type MediaDoc = {
  [key: string]: unknown
  filename?: null | string
  focalX?: null | number
  focalY?: null | number
  id: number | string
  mimeType?: null | string
  prefix?: null | string
  url?: null | string
}

export type GetOriginalArgs = {
  collection: CollectionSlug
  doc: MediaDoc
  req: PayloadRequest
}

export type OriginalFile = {
  data: Buffer
  mimeType?: string
}

/** Loads the original upload so the worker can generate the image sizes from it. */
export type GetOriginal = (args: GetOriginalArgs) => Promise<OriginalFile>

/**
 * The image sizes of a collection. An array replaces the collection's own `upload.imageSizes`;
 * a function receives them and returns the sizes to use (add, remove, change).
 */
export type ImageSizesOption = ((current: ImageSize[]) => ImageSize[]) | ImageSize[]

/** File name the worker gives the processed original. Return the current name to keep it. */
export type FilenameOption = (args: { doc: MediaDoc; filename: string }) => string

export type CollectionQueueOptions = {
  /** Applied to every size that has no `formatOptions` of its own (e.g. AVIF or WebP). */
  defaultFormatOptions?: ImageUploadFormatOptions
  /**
   * The file name of the processed original. Defaults to appending `-<id>`, so the URL of the
   * original changes after processing (safe with immutable CDN caching). `false` keeps the name.
   */
  filename?: false | FilenameOption
  /** How the worker loads the original. Defaults to the plugin-level `getOriginal`. */
  getOriginal?: GetOriginal
  /** See {@link ImageSizesOption}. Defaults to the collection's own `upload.imageSizes`. */
  imageSizes?: ImageSizesOption
  /** Mime types that get queued. Defaults to the common raster image types. */
  mimeTypes?: string[]
}

export type TaskErrorHandler = (args: {
  error: unknown
  req?: PayloadRequest
  taskSlug: string
}) => Promise<void> | void

export type MediaQueueOptions = {
  /** Remove completed jobs older than `retentionMs` every `cron`. `false` disables it. */
  cleanup?: { cron?: string; retentionMs?: number } | false
  /**
   * Collections to process in the queue. `true` uses the defaults; an object customizes it.
   *
   * @example { media: true }
   * @example { media: { imageSizes: (sizes) => sizes.filter((s) => s.name !== 'hero') } }
   */
  collections: Partial<Record<CollectionSlug, CollectionQueueOptions | true>>
  /** Applied to every size without `formatOptions`, in every collection (collection wins). */
  defaultFormatOptions?: ImageUploadFormatOptions
  /** Disable the plugin entirely without removing it from the config. */
  disabled?: boolean
  /**
   * Add `GET /api/<collection>/image-sizes`, which lists the configured sizes (name, width,
   * height, format) so a frontend can build `srcset`s from the CMS instead of hardcoding them.
   * Defaults to `true`.
   */
  exposeImageSizes?: boolean
  /**
   * Default for collections without their own `getOriginal`. Defaults to `storageOriginal`: the
   * collection's storage adapter (any of them), then local storage, then `doc.url`.
   */
  getOriginal?: GetOriginal
  /**
   * Whether this process is the queue worker. Defaults to `process.env.PAYLOAD_JOBS_WORKER ===
   * 'true'`. Outside the worker the plugin switches sharp off, so uploads never resize inline.
   */
  isWorker?: boolean
  /**
   * Block `GET /api/payload-jobs/run` and `/handle-schedules` for everyone. Jobs run in the
   * worker (Local API, no access check). Defaults to `true`; ignored when you set `jobs.access.run`
   * yourself.
   */
  lockRunEndpoint?: boolean
  /**
   * `queue` (default): web instances only upload, the worker generates the sizes.
   * `inline`: Payload's normal behaviour (sizes during the upload) while keeping the fields and
   * endpoint, e.g. for a local setup without a worker.
   */
  mode?: 'inline' | 'queue'
  /** Called when a task fails, e.g. to report to Sentry. Errors are logged regardless. */
  onTaskError?: TaskErrorHandler
  /** Queue names. Defaults: `media-processing` and `maintenance`. */
  queues?: { maintenance?: string; media?: string }
  /** Retries for the processing task. Defaults to 3 attempts with exponential backoff from 10 s. */
  retries?: TaskConfig['retries']
  /** Show the `payload-jobs` collection in the admin (in this group). Defaults to `false`. */
  showJobsInAdmin?: { group?: string } | boolean
  /** Add the processing progress bar to the edit view. Defaults to `true`. */
  statusComponent?: boolean
  /** Requeue media whose job died with the worker. `false` disables it. */
  watchdog?:
    | {
        batchSize?: number
        cron?: string
        maxRecoveries?: number
        stalledAfterMs?: number
      }
    | false
}

export type ResolvedCollectionOptions = {
  defaultFormatOptions?: ImageUploadFormatOptions
  filename: false | FilenameOption
  getOriginal: GetOriginal
  mimeTypes: string[]
  slug: CollectionSlug
}

export type ResolvedOptions = {
  cleanup: { cron: string; retentionMs: number } | false
  collections: ResolvedCollectionOptions[]
  isWorker: boolean
  mode: 'inline' | 'queue'
  onTaskError?: TaskErrorHandler
  queues: { maintenance: string; media: string }
  watchdog:
    { batchSize: number; cron: string; maxRecoveries: number; stalledAfterMs: number } | false
}

export type { CollectionConfig }
