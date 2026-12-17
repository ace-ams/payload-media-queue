import type { S3ClientConfig } from '@aws-sdk/client-s3'

import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import path from 'path'

import type { GetOriginal } from '../types.js'

/**
 * `getOriginal` that reads the original straight from an S3 bucket (DigitalOcean Spaces, AWS),
 * for private buckets or when the public URL sits behind a cache.
 *
 * @example
 * mediaQueue({
 *   collections: { media: true },
 *   getOriginal: s3Original({ bucket: process.env.S3_BUCKET!, config: { endpoint, region, credentials } }),
 * })
 */
export const s3Original = ({
  bucket,
  client,
  config,
  prefix,
}: {
  bucket: string
  /** An existing client; otherwise one is made from `config`. */
  client?: S3Client
  config?: S3ClientConfig
  /** Used when the doc has no `prefix` of its own (the storage plugin stores it per doc). */
  prefix?: string
}): GetOriginal => {
  const s3 = client ?? new S3Client(config ?? {})

  return async ({ doc }) => {
    if (!doc.filename) throw new Error(`Media ${String(doc.id)} has no filename`)

    const key = path.posix.join(doc.prefix || prefix || '', doc.filename)
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
    if (!object.Body) throw new Error(`Object ${key} has no body`)

    return {
      data: Buffer.from(await object.Body.transformToByteArray()),
      mimeType: object.ContentType || undefined,
    }
  }
}
