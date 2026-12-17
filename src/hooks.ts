import type { CollectionAfterChangeHook, CollectionBeforeChangeHook } from 'payload'

import type { ResolvedCollectionOptions, ResolvedOptions } from './types.js'

import { PROCESS_MEDIA_TASK } from './defaults.js'

/** Set on `req.context` by the worker's own update, so that update does not queue itself again. */
export const PROCESSING_CONTEXT_KEY = 'aceMediaQueueProcessing'

const shouldQueue = (
  req: Parameters<CollectionBeforeChangeHook>[0]['req'],
  collection: ResolvedCollectionOptions,
) =>
  !req.context?.[PROCESSING_CONTEXT_KEY] &&
  Boolean(req.file) &&
  collection.mimeTypes.includes(req.file!.mimetype)

/** Marks a doc with a new image file as `queued` (and resets the previous processing state). */
export const markQueuedHook =
  (collection: ResolvedCollectionOptions): CollectionBeforeChangeHook =>
  ({ data, req }) => {
    if (!shouldQueue(req, collection)) return data

    return {
      ...data,
      processingCompletedAt: null,
      processingError: null,
      processingQueuedAt: new Date().toISOString(),
      processingRecoveries: 0,
      processingStartedAt: null,
      processingStatus: 'queued',
    }
  }

/** Queues the job that generates the image sizes for a doc with a new image file. */
export const queueProcessingHook =
  (collection: ResolvedCollectionOptions, options: ResolvedOptions): CollectionAfterChangeHook =>
  async ({ doc, operation, req }) => {
    if (!shouldQueue(req, collection)) return doc

    await req.payload.jobs.queue({
      input: { collection: collection.slug, docId: String(doc.id) },
      queue: options.queues.media,
      req,
      task: PROCESS_MEDIA_TASK as never,
    })

    req.payload.logger.info(
      `[media-queue] Queued image sizes for ${collection.slug} ${String(doc.id)} (${operation})`,
    )
    return doc
  }
