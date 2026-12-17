'use client'

import { useConfig, useDocumentInfo } from '@payloadcms/ui'
import { useRouter } from 'next/navigation.js'
import { useEffect, useRef, useState } from 'react'

import './MediaProcessingStatus.css'

type ProcessingStatus = 'failed' | 'processing' | 'queued' | 'ready'

type MediaStatusData = {
  createdAt?: null | string
  processingCompletedAt?: null | string
  processingError?: null | string
  processingQueuedAt?: null | string
  processingStartedAt?: null | string
  processingStatus?: null | ProcessingStatus
}

// Observed: ~40-50 s for a full set of AVIF sizes on a 1 vCPU worker. Progress approaches but
// never reaches 100% until the job actually completes.
const ESTIMATED_DURATION_SECONDS = 40
const QUEUED_PROGRESS = 8
const MAX_PROCESSING_PROGRESS = 95
const POLL_INTERVAL_MS = 2000
const MAX_POLLS = 150

const getProcessingProgress = (startedAt?: null | string, now = Date.now()): number => {
  if (!startedAt) return QUEUED_PROGRESS
  const elapsedSeconds = Math.max(0, (now - new Date(startedAt).getTime()) / 1000)
  const eased = 1 - Math.exp(-elapsedSeconds / ESTIMATED_DURATION_SECONDS)
  return Math.min(
    MAX_PROCESSING_PROGRESS,
    QUEUED_PROGRESS + eased * (MAX_PROCESSING_PROGRESS - QUEUED_PROGRESS),
  )
}

/** Progress bar in the edit view while the worker generates the image sizes. */
export const MediaProcessingStatus = () => {
  const { config } = useConfig()
  const { id, collectionSlug, initialData } = useDocumentInfo()
  const router = useRouter()
  const [data, setData] = useState<MediaStatusData>((initialData || {}) as MediaStatusData)
  const [now, setNow] = useState(0)
  const status = (data.processingStatus || 'ready') as ProcessingStatus
  const observedProcessing = useRef(status === 'queued' || status === 'processing')

  useEffect(() => {
    if (!id || !collectionSlug) return

    const createdAt = data.createdAt ? new Date(data.createdAt).getTime() : 0
    const recentlyCreated = createdAt > 0 && Date.now() - createdAt < 5 * 60 * 1000
    if (!recentlyCreated && !observedProcessing.current) return

    let stopped = false
    let pollCount = 0

    const poll = async () => {
      const response = await fetch(`${config.routes.api}/${collectionSlug}/${id}?depth=0`, {
        credentials: 'include',
      })
      if (!response.ok) return
      const nextData = (await response.json()) as MediaStatusData
      if (stopped) return

      setNow(Date.now())
      const nextStatus = nextData.processingStatus || 'ready'
      if (nextStatus === 'queued' || nextStatus === 'processing') {
        observedProcessing.current = true
      }

      setData(nextData)

      if (observedProcessing.current && (nextStatus === 'ready' || nextStatus === 'failed')) {
        stopped = true
        router.refresh()
      }
    }

    void poll()
    const interval = window.setInterval(() => {
      pollCount += 1
      setNow(Date.now())
      void poll()
      if (stopped || pollCount >= MAX_POLLS) window.clearInterval(interval)
    }, POLL_INTERVAL_MS)

    return () => {
      stopped = true
      window.clearInterval(interval)
    }
  }, [collectionSlug, config.routes.api, data.createdAt, id, router])

  const startedAt = data.processingStatus === 'processing' ? data.processingStartedAt : null
  const progress =
    status === 'ready' || status === 'failed' ? 100 : getProcessingProgress(startedAt, now)

  if (status === 'ready') return null

  return (
    <div className="media-processing-status">
      {(status === 'queued' || status === 'processing') && (
        <div
          aria-label={`Image ${status}, ${Math.round(progress)}% complete`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.round(progress)}
          className="media-processing-status__progress"
          role="progressbar"
        >
          <span style={{ width: `${progress}%` }} />
        </div>
      )}
      <p className="media-processing-status__detail">
        {status === 'queued' && 'Waiting to process image'}
        {status === 'processing' && 'Generating responsive images'}
        {status === 'failed' && (data.processingError || 'Image processing failed')}
      </p>
    </div>
  )
}
