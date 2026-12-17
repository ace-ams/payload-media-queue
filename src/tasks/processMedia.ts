import type { PayloadRequest, TaskConfig } from 'payload'

import path from 'path'

import type { MediaDoc, ResolvedOptions } from '../types.js'

import { PROCESS_MEDIA_TASK } from '../defaults.js'
import { PROCESSING_CONTEXT_KEY } from '../hooks.js'
import { getCollectionOptions } from '../store.js'
import { reportTaskError } from './reportTaskError.js'

const isTransientWriteConflict = (error: unknown) =>
  error instanceof Error &&
  (error.message.includes('Write conflict') || error.message.includes('TransientTransactionError'))

/** Retries MongoDB write conflicts (the admin may save the doc while the worker updates it). */
export const withWriteRetry = async <T>(operation: () => Promise<T>): Promise<T> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (!isTransientWriteConflict(error) || attempt >= 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt))
    }
  }
}

/** Appends `-<id>` once, so the processed original gets a new URL (immutable CDN caching). */
export const defaultProcessedFilename = ({
  doc,
  filename,
}: {
  doc: MediaDoc
  filename: string
}) => {
  const parsed = path.parse(filename)
  const suffix = `-${String(doc.id)}`
  return parsed.name.endsWith(suffix) ? filename : `${parsed.name}${suffix}${parsed.ext}`
}

type Input = { collection: string; docId: string }

export const processMediaTask = (
  options: Pick<ResolvedOptions, 'onTaskError'> & { retries?: TaskConfig['retries'] },
): TaskConfig<{ input: Input; output: Input }> => ({
  slug: PROCESS_MEDIA_TASK,
  handler: async ({ input, req }) => {
    const { collection: slug, docId } = input
    const collection = getCollectionOptions(req.payload, slug)

    const updateStatus = (data: Record<string, null | string>) =>
      withWriteRetry(() =>
        req.payload.update({
          id: docId,
          collection: slug as never,
          data,
          depth: 0,
          disableTransaction: true,
          overrideAccess: true,
        }),
      )

    await updateStatus({
      processingError: null,
      processingStartedAt: new Date().toISOString(),
      processingStatus: 'processing',
    })

    try {
      if (!req.payload.config.sharp) {
        throw new Error(
          'sharp is not set in this process. Run the worker with PAYLOAD_JOBS_WORKER=true (or the plugin option isWorker) and pass `sharp` to buildConfig.',
        )
      }

      const doc = (await req.payload.findByID({
        id: docId,
        collection: slug as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as MediaDoc

      if (!doc.filename || !doc.mimeType || !collection.mimeTypes.includes(doc.mimeType)) {
        await updateStatus({
          processingCompletedAt: new Date().toISOString(),
          processingStatus: 'ready',
        })
        return { output: input }
      }

      const original = await collection.getOriginal({ collection: slug as never, doc, req })
      const filename = collection.filename
        ? collection.filename({ doc, filename: doc.filename })
        : doc.filename

      await withWriteRetry(() =>
        req.payload.update({
          id: doc.id,
          collection: slug as never,
          // Keep the stored file data; the new file only regenerates the sizes.
          data: {
            filename: doc.filename,
            filesize: doc.filesize,
            height: doc.height,
            mimeType: doc.mimeType,
            prefix: doc.prefix,
            width: doc.width,
          } as never,
          depth: 0,
          disableTransaction: true,
          file: {
            name: filename,
            data: original.data,
            mimetype: original.mimeType || doc.mimeType!,
            size: original.data.length,
          },
          overrideAccess: true,
          overwriteExistingFiles: true,
          req: {
            context: { [PROCESSING_CONTEXT_KEY]: true },
            query: {
              uploadEdits: {
                focalPoint: { x: doc.focalX ?? 50, y: doc.focalY ?? 50 },
              },
            },
          } as Partial<PayloadRequest>,
        }),
      )

      await updateStatus({
        processingCompletedAt: new Date().toISOString(),
        processingStatus: 'ready',
      })

      return { output: input }
    } catch (error) {
      await reportTaskError(options.onTaskError, { error, req, taskSlug: PROCESS_MEDIA_TASK })
      await updateStatus({
        processingCompletedAt: new Date().toISOString(),
        processingError: error instanceof Error ? error.message : String(error),
        processingStatus: 'failed',
      })
      throw error
    }
  },
  inputSchema: [
    { name: 'collection', type: 'text', required: true },
    { name: 'docId', type: 'text', required: true },
  ],
  outputSchema: [
    { name: 'collection', type: 'text', required: true },
    { name: 'docId', type: 'text', required: true },
  ],
  retries: options.retries ?? { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
})
