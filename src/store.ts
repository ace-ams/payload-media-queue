import type { Payload, SanitizedConfig } from 'payload'

import type { ResolvedCollectionOptions, ResolvedOptions } from './types.js'

import { PLUGIN_KEY } from './defaults.js'

/** The resolved plugin options, kept on `config.custom` so tasks and the worker can read them. */
export const getMediaQueueOptions = (
  source: Payload | Pick<SanitizedConfig, 'custom'>,
): ResolvedOptions => {
  const config = 'config' in source ? source.config : source
  const options = (config.custom as Record<string, unknown> | undefined)?.[PLUGIN_KEY]
  if (!options) {
    throw new Error('[payload-media-queue] The plugin is not registered in this Payload config.')
  }
  return options as ResolvedOptions
}

export const getCollectionOptions = (
  source: Payload | Pick<SanitizedConfig, 'custom'>,
  slug: string,
): ResolvedCollectionOptions => {
  const options = getMediaQueueOptions(source).collections.find((entry) => entry.slug === slug)
  if (!options) {
    throw new Error(`[payload-media-queue] Collection "${slug}" is not handled by the plugin.`)
  }
  return options
}
