import { createLogger } from '@/lib/log'
import type { Payload } from 'payload'

const log = createLogger('payment-events')

/** True when this gateway event id has already been processed (audit item 7). */
export async function findProcessedPaymentEvent(
  payload: Payload,
  eventId: string,
): Promise<boolean> {
  const existing = await payload.find({
    collection: 'payment-events',
    where: { eventId: { equals: eventId } },
    limit: 1,
    depth: 0,
    pagination: false,
  })
  return existing.docs.length > 0
}

/**
 * Record a processed event. A unique-index violation means a concurrent
 * delivery recorded it first, which is fine: the order update itself is
 * conditional and idempotent. Any other failure is logged, not thrown, since
 * the event has already been applied and must not be retried because of the
 * bookkeeping row.
 */
export async function recordPaymentEvent(
  payload: Payload,
  entry: { eventId: string; eventType?: string; orderId?: number; outcome: string },
): Promise<void> {
  try {
    await payload.create({
      collection: 'payment-events',
      data: {
        eventId: entry.eventId,
        eventType: entry.eventType ?? null,
        order: entry.orderId ?? null,
        outcome: entry.outcome,
      },
    })
  } catch (err) {
    log.warn('could not record processed event (likely a concurrent duplicate)', {
      eventId: entry.eventId,
      err,
    })
  }
}
