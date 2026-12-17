import type { Field } from 'payload'

import { PROCESSING_STATUSES } from './defaults.js'

export const PROCESSING_FIELD_NAMES = [
  'processingStatus',
  'processingQueuedAt',
  'processingStartedAt',
  'processingCompletedAt',
  'processingError',
  'processingRecoveries',
] as const

const hidden = { hidden: true, readOnly: true }

/** Fields that track where a media doc is in the queue. Hidden in the admin, readable in the API. */
export const processingFields = (): Field[] => [
  {
    name: 'processingStatus',
    type: 'select',
    admin: hidden,
    defaultValue: 'ready',
    options: PROCESSING_STATUSES.map((value) => ({
      label: value.charAt(0).toUpperCase() + value.slice(1),
      value,
    })),
  },
  { name: 'processingQueuedAt', type: 'date', admin: hidden },
  { name: 'processingStartedAt', type: 'date', admin: hidden },
  { name: 'processingCompletedAt', type: 'date', admin: hidden },
  { name: 'processingError', type: 'textarea', admin: hidden },
  {
    // How often the watchdog put this doc back in the queue after its job stopped without
    // finishing. Reset when a new file is uploaded.
    name: 'processingRecoveries',
    type: 'number',
    admin: hidden,
  },
]
