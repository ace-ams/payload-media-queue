# Payload Media Queue

A [Payload CMS](https://payloadcms.com) plugin that generates image sizes in a **background queue worker** instead of during the upload request.

Generating many sizes (AVIF especially) during the upload can take more memory than a small web instance has: the container gets OOM-killed and restarts mid-upload. With this plugin the web instances only store the original; a separate worker generates the sizes one image at a time.

## How it works

1. Outside the worker the plugin switches `sharp` off, so Payload stores only the original.
2. A `beforeChange` hook marks the doc `processingStatus: 'queued'`; an `afterChange` hook queues a `processMediaImage` job.
3. The worker (`runJobsWorker`, started with `PAYLOAD_JOBS_WORKER=true`) has sharp, loads the original and re-saves it, so Payload generates the `imageSizes` there.
4. A watchdog requeues media whose job died with the worker (deploy, restart, OOM); images that keep killing the worker are marked `failed` after 3 attempts. Completed jobs are cleaned up after 7 days.
5. The edit view shows a progress bar while the doc is `queued` or `processing`.

## Installation

```sh
npm i @ace-ams/payload-media-queue
```

`sharp` stays a dependency of your project (`buildConfig({ sharp })`).

### 1. Config

```ts
import { mediaQueue } from '@ace-ams/payload-media-queue'

export default buildConfig({
  sharp,
  plugins: [
    mediaQueue({
      collections: { media: true },
    }),
    // ...the storage plugin (s3Storage etc.)
  ],
})
```

Run `npm run generate:importmap` afterwards (the status component).

### 2. Worker

```ts
// src/worker.ts
import config from '@payload-config'
import { runJobsWorker } from '@ace-ams/payload-media-queue/worker'

await runJobsWorker({ config })
```

```json
// package.json
"jobs:worker": "cross-env NODE_OPTIONS=--no-deprecation PAYLOAD_JOBS_WORKER=true payload run src/worker.ts"
```

### 3. DigitalOcean App Platform

Same image as the CMS, with a `run_command`. Copy the `envs` of the `cms` service.

```yaml
workers:
- name: queue-worker
  run_command: npm run jobs:worker
  instance_count: 1            # keep 1: the startup recovery assumes a single worker
  instance_size_slug: apps-s-1vcpu-2gb
  image:
    registry: ace-ams
    registry_type: DOCR
    repository: <project>
    tag: cms-latest
    deploy_on_push: {}
  envs:
  - key: DATABASE_URL
    ...
```

### 4. Local (docker-compose)

Add a `queue-worker` service next to `cms` with `command: npm run jobs:worker`, or use `mode: 'inline'` locally (see below).

### 5. Frontend

Until the worker is done, `sizes` are empty. Fall back to the original `url`:

```ts
img.sizes?.desktop?.url || img.sizes?.tablet?.url || img.url
```

## Options

| Option                 | Default                                                          |                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `collections`          | —                                                                | `{ media: true }` or `{ media: { ...collection options } }`                                                           |
| `defaultFormatOptions` | —                                                                | Applied to every size without its own `formatOptions`, e.g. `{ format: 'avif', options: { effort: 2, quality: 80 } }` |
| `getOriginal`          | fetch `doc.url`                                                  | How the worker loads the original. See `s3Original` below                                                             |
| `mode`                 | `'queue'`                                                        | `'inline'`: normal Payload behaviour (sizes during upload), keeps fields and endpoint. Handy locally without a worker |
| `isWorker`             | `PAYLOAD_JOBS_WORKER === 'true'`                                 | Whether this process is the worker                                                                                    |
| `queues`               | `{ media: 'media-processing', maintenance: 'maintenance' }`      | Queue names                                                                                                           |
| `retries`              | 3 attempts, exponential from 10 s                                | Retries of the processing task                                                                                        |
| `watchdog`             | every 10 min, stalled after 30 min, max 3 recoveries, 50 per run | `false` to disable                                                                                                    |
| `cleanup`              | every hour, keep 7 days                                          | `false` to disable (then jobs are deleted on completion)                                                              |
| `exposeImageSizes`     | `true`                                                           | `GET /api/<collection>/image-sizes`                                                                                   |
| `statusComponent`      | `true`                                                           | Progress bar in the edit view                                                                                         |
| `showJobsInAdmin`      | `false`                                                          | `true` or `{ group: 'System' }`                                                                                       |
| `lockRunEndpoint`      | `true`                                                           | Blocks `/api/payload-jobs/run` unless you set `jobs.access.run` yourself                                              |
| `onTaskError`          | —                                                                | `({ taskSlug, error, req }) => …`, e.g. Sentry                                                                        |
| `disabled`             | `false`                                                          |                                                                                                                       |

### Collection options

| Option                 | Default                              |                                                                                                    |
| ---------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `imageSizes`           | the collection's `upload.imageSizes` | An array replaces them; a function adapts them                                                     |
| `defaultFormatOptions` | plugin-level                         |                                                                                                    |
| `mimeTypes`            | avif, gif, jpeg, png, tiff, webp     | Which uploads get queued                                                                           |
| `getOriginal`          | plugin-level                         |                                                                                                    |
| `filename`             | append `-<id>`                       | Name of the processed original (new URL → safe with immutable CDN caching). `false` keeps the name |

### Image sizes, dynamically

The sizes stay defined in the project. Adapt them per project without copying:

```ts
mediaQueue({
  defaultFormatOptions: { format: 'webp', options: { quality: 80 } },
  collections: {
    media: {
      imageSizes: (sizes) => [
        ...sizes.filter((size) => size.name !== 'desktop_2x'),
        { name: 'og', width: 1200, height: 630, formatOptions: { format: 'jpeg' } },
      ],
    },
  },
})
```

The frontend can read them instead of hardcoding them:

```http
GET /api/media/image-sizes
[{ "name": "thumbnail", "width": 400, "height": 300, "format": "avif" }, ...]
```

### Private buckets

```ts
import { s3Original } from '@ace-ams/payload-media-queue/s3'

mediaQueue({
  collections: { media: true },
  getOriginal: s3Original({
    bucket: process.env.OBJECT_STORAGE_BUCKET!,
    prefix: process.env.OBJECT_STORAGE_PREFIX,
    config: {
      endpoint: process.env.OBJECT_STORAGE_ENDPOINT,
      region: process.env.OBJECT_STORAGE_REGION,
      credentials: {
        accessKeyId: process.env.OBJECT_STORAGE_ACCESS_KEY_ID!,
        secretAccessKey: process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY!,
      },
    },
  }),
})
```

Requires `@aws-sdk/client-s3` (already installed with `@payloadcms/storage-s3`).

## Worker options

`runJobsWorker({ config, ... })`

| Option                   | Default  |                                                            |
| ------------------------ | -------- | ---------------------------------------------------------- |
| `jobsPerTick`            | `1`      | One image at a time keeps memory to a single image         |
| `intervalMs`             | `10000`  |                                                            |
| `queues`                 | `'all'`  | The worker also runs the project's own tasks               |
| `runSchedules`           | `true`   |                                                            |
| `sharpConcurrency`       | `1`      | Threads per sharp operation                                |
| `shutdownMaxWaitMs`      | `90000`  | DigitalOcean kills 120 s after SIGTERM                     |
| `startupRecoveryDelayMs` | `300000` |                                                            |
| `releaseTasks`           | `[]`     | Own scheduled task slugs to release when left `processing` |
| `onStartupRecovery`      | —        | Own recovery logic (e.g. resetting imports)                |

## Your own tasks

The plugin adds its tasks to `jobs.tasks`; keep your own there. For your own scheduled tasks, use the stalled-run guard so a killed run does not stop the schedule for good:

```ts
import { releaseStalledRunsBeforeSchedule } from '@ace-ams/payload-media-queue'

schedule: [
  {
    cron: '0 3 * * *',
    queue: 'maintenance',
    hooks: { beforeSchedule: releaseStalledRunsBeforeSchedule },
  },
]
```

## Existing media

Docs that existed before the plugin already have their sizes. Their `processingStatus` is empty, which the status component and the watchdog treat as ready. No migration needed on MongoDB; on Postgres, run `payload migrate:create` for the new fields.

## Development

```sh
npm install
npm test      # vitest
npm run check # tsc
npm run build
```
