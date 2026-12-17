import type { GetOriginal } from './types.js'

/**
 * `getOriginal` that fetches the file from `doc.url` (the last fallback of `storageOriginal`). Works with a public bucket or CDN
 * (absolute URLs) and with Payload's own file route (relative URLs, resolved against
 * `serverURL`). Use `s3Original` from `@ace-ams/payload-media-queue/s3` for private buckets.
 */
export const fetchOriginal: GetOriginal = async ({ doc, req }) => {
  if (!doc.url) {
    throw new Error(`Media ${String(doc.id)} has no url to load the original from`)
  }

  const base = req.payload.config.serverURL || process.env.PAYLOAD_SERVER_URL
  if (!/^https?:\/\//.test(doc.url) && !base) {
    throw new Error(
      `Media ${String(doc.id)} has a relative url (${doc.url}); set serverURL or pass getOriginal`,
    )
  }

  const url = new URL(doc.url, base || undefined)
  // A CDN may still serve an older object under the same key; ask for a fresh copy.
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`Loading the original of media ${String(doc.id)} failed: ${response.status}`)
  }

  return {
    data: Buffer.from(await response.arrayBuffer()),
    mimeType: response.headers.get('content-type')?.split(';')[0] || undefined,
  }
}
