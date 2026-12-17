import type { PayloadRequest } from 'payload'

import type { TaskErrorHandler } from '../types.js'

/** Logs a task failure and passes it to `onTaskError`, never throwing from the reporting itself. */
export const reportTaskError = async (
  handler: TaskErrorHandler | undefined,
  args: { error: unknown; req?: PayloadRequest; taskSlug: string },
) => {
  args.req?.payload.logger.error({ err: args.error, msg: `[media-queue] ${args.taskSlug} failed` })
  if (!handler) return
  try {
    await handler(args)
  } catch (reportingError) {
    args.req?.payload.logger.error({
      err: reportingError,
      msg: `[media-queue] onTaskError threw while reporting ${args.taskSlug}`,
    })
  }
}
