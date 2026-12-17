import { buildConfig } from 'payload'
import { mediaQueue } from '/sessions/rcw-015j8fdzg26u3abh6suk2cvh/mnt/payload-plugins/payload-media-queue/dist/index.js'
const config = await buildConfig({
  secret: 'x',
  db: { defaultIDType: 'text', init: () => ({ name: 'fake', defaultIDType: 'text' }) },
  collections: [{ slug: 'media', fields: [{ name: 'alt', type: 'text' }], upload: { imageSizes: [{ name: 'thumbnail', width: 400 }] } }],
  plugins: [mediaQueue({ collections: { media: true }, defaultFormatOptions: { format: 'webp' } })],
})
const media = config.collections.find((c) => c.slug === 'media')
console.log('sharp', config.sharp, 'tasks', config.jobs.tasks.map((t) => t.slug))
console.log('jobs collection', config.collections.some((c) => c.slug === 'payload-jobs'))
console.log('sizes', JSON.stringify(media.upload.imageSizes))
console.log('fields', media.fields.map((f) => f.name).filter(Boolean).join(','))
