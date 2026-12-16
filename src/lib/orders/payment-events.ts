import { createLogger } from '@/lib/log'
import type { Payload } from 'payload'

const log = createLogger('payment-events')

/**
 * True when any of these dedupe keys has already been processed (audit item 7).
 * Empty keys are ignored; with none left, nothing counts as processed.
 */
export async function findProcessedPaymentEvent(
  payload: Payload,
  keys: string | readonly (string | null | undefined)[],
): Promise<boolean> {
  const list = (typeof keys === 'string' ? [keys] : keys).filter(
    (key): key is string => typeof key === 'string' && key.length > 0,
  )
  if (list.length === 0) return false
  const existing = await payload.find({
    collection: 'payment-events',
    where: { eventId: { in: list } },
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
