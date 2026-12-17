import type { PayloadRequest, SanitizedCollectionConfig } from 'payload'

import fs from 'fs/promises'
import path from 'path'

import type { GetOriginal, MediaDoc, OriginalFile } from './types.js'

import { fetchOriginal } from './original.js'

const MAX_REDIRECTS = 3

/** Reads a handler's Response, following a redirect (signed downloads answer with a 302). */
const readResponse = async (response: Response, doc: MediaDoc): Promise<OriginalFile> => {
  let current = response
  for (let redirects = 0; current.status >= 300 && current.status < 400; redirects += 1) {
    const location = current.headers.get('location')
    if (!location || redirects >= MAX_REDIRECTS) break
    current = await fetch(location, { cache: 'no-store' })
  }

  if (!current.ok) {
    throw new Error(
      `The storage adapter answered ${current.status} for the original of ${String(doc.id)}`,
    )
  }

  return {
    data: Buffer.from(await current.arrayBuffer()),
    mimeType: current.headers.get('content-type')?.split(';')[0] || undefined,
  }
}

/** Tries the collection's `upload.handlers`: the hook every storage adapter serves files from. */
const fromHandlers = async (
  config: SanitizedCollectionConfig,
  doc: MediaDoc,
  req: PayloadRequest,
): Promise<OriginalFile | undefined> => {
  const upload = typeof config.upload === 'object' ? config.upload : undefined
  const headers = new Headers()

  for (const handler of upload?.handlers ?? []) {
    const response = await handler(req, {
      doc: doc as never,
      headers,
      params: {
        collection: config.slug,
        filename: doc.filename!,
        prefix: typeof doc.prefix === 'string' ? doc.prefix : undefined,
      },
    })
    if (response instanceof Response) return readResponse(response, doc)
  }

  return undefined
}

/** Payload's own local storage (`staticDir`), when the collection has no storage adapter. */
const fromDisk = async (config: SanitizedCollectionConfig, doc: MediaDoc) => {
  const upload = typeof config.upload === 'object' ? config.upload : undefined
  if (!upload || upload.disableLocalStorage) return undefined

  const dir = path.resolve(upload.staticDir || config.slug)
  const filePath = path.resolve(dir, doc.filename!)
  if (!filePath.startsWith(dir + path.sep)) {
    throw new Error(`Invalid filename for ${String(doc.id)}: ${doc.filename}`)
  }

  try {
    return { data: await fs.readFile(filePath), mimeType: doc.mimeType || undefined }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Default `getOriginal`: loads the original through Payload's own storage layer, so it works
 * with every storage adapter (S3, Azure, GCS, Vercel Blob, UploadThing, R2, …) and with local
 * storage, without HTTP, CDN caches or extra credentials:
 *
 * 1. the collection's `upload.handlers`, which every `@payloadcms/storage-*` adapter registers
 *    to serve `/api/<collection>/file/<filename>` (the same call Payload's file endpoint makes);
 * 2. the local `staticDir`, when local storage is enabled;
 * 3. fetching `doc.url`, e.g. with `disablePayloadAccessControl: true`, where the adapter
 *    registers no handler and files are served straight from the bucket.
 */
export const storageOriginal: GetOriginal = async (args) => {
  const { collection, doc, req } = args
  if (!doc.filename) throw new Error(`Media ${String(doc.id)} has no filename`)

  const config = req.payload.collections[collection]?.config
  if (!config) throw new Error(`Unknown collection "${collection}"`)

  return (
    (await fromHandlers(config, doc, req)) ??
    (await fromDisk(config, doc)) ??
    (await fetchOriginal(args))
  )
}
