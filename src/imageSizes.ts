import type { ImageSize, ImageUploadFormatOptions } from 'payload'

import type { ImageSizesOption } from './types.js'

/** The collection's sizes after the `imageSizes` option and the default format options. */
export const resolveImageSizes = ({
  current = [],
  defaultFormatOptions,
  option,
}: {
  current?: ImageSize[]
  defaultFormatOptions?: ImageUploadFormatOptions
  option?: ImageSizesOption
}): ImageSize[] => {
  const sizes = typeof option === 'function' ? option([...current]) : (option ?? current)

  return sizes.map((size) =>
    size.formatOptions || !defaultFormatOptions
      ? size
      : { ...size, formatOptions: defaultFormatOptions },
  )
}

export type PublicImageSize = {
  format?: string
  height?: number
  name: string
  width?: number
}

/** The public description of the sizes, as served by `GET /api/<collection>/image-sizes`. */
export const describeImageSizes = (sizes: ImageSize[] = []): PublicImageSize[] =>
  sizes.map((size) => ({
    format:
      typeof size.formatOptions?.format === 'string'
        ? size.formatOptions.format
        : size.formatOptions?.format?.id,
    height: size.height ?? undefined,
    name: size.name,
    width: size.width ?? undefined,
  }))
