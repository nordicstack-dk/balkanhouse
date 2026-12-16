import { getPaymentGateway, InvalidWebhookPayloadError } from '@/lib/payment'
import { isWebhookTooOld } from '@/lib/payment/frisbii'
import { applyPaymentWebhook } from '@/lib/orders/apply-payment-webhook'
import { findProcessedPaymentEvent, recordPaymentEvent } from '@/lib/orders/payment-events'
import { getPayloadClient } from '@/lib/payload'

// Give the handler room to ride out a Neon cold start (which can take 20s+) and
// mark the order paid, rather than being killed mid-write and forcing Frisbii
// to retry the whole event.
export const maxDuration = 60

const INVALID_BODY = { error: 'Invalid webhook body' } as const

/** A request-controlled value, safe to log: strings only, bounded. */
function loggable(value: unknown): string | undefined {
  return typeof value === 'string' ? value.slice(0, 128) : undefined
}

export async function POST(request: Request) {
  const rawBody = await request.text()

  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  // `null`, an array or a scalar parses as JSON but is not a webhook; reading
  // fields off it used to throw outside the try below and answer 500 (INPUT-8).
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json(INVALID_BODY, { status: 400 })
  }

  const headers = Object.fromEntries(request.headers.entries())
  const event = body as Record<string, unknown>

  console.log('[flatpay webhook] received', {
    webhookId: loggable(event.id),
    eventType: loggable(event.event_type),
    invoice: loggable(event.invoice),
    sessionId: loggable(event.payment_method_reference),
    eventId: loggable(event.event_id),
  })

  try {
    const gateway = getPaymentGateway()
    // Verifies the signature first; throws on a bad one.
    const result = await gateway.handleWebhook(body, headers)

    if (isWebhookTooOld(result.eventTimestamp)) {
      // Older than Frisbii's 3-day retry window: a replay, not a delivery.
      // Answer 200 so it is not retried, and change nothing.
      console.warn('[flatpay webhook] ignored: event older than the retry window', {
        webhookId: result.webhookId,
        eventId: result.eventId,
        timestamp: result.eventTimestamp,
      })
      return Response.json({ ok: true, applied: false, reason: 'stale_event' })
    }

    const payload = await getPayloadClient()

    // Dedupe (audit item 7) on the webhook `id`, which the signature covers
    // (security review AUTHZ-9): a captured delivery replayed with a fresh,
    // unsigned `event_id` is still recognised. Without a secret (local dev
    // only) nothing is signed and `event_id` is the fallback key.
    //
    // The lookup also matches the event_id, because rows written before this
    // change are keyed by it; a redelivery of an event processed then is still
    // skipped. That match can only ever skip work, never cause it, and every
    // new row is keyed by the signed id.
    const dedupeKey = result.webhookId ?? result.eventId
    if (dedupeKey && (await findProcessedPaymentEvent(payload, [dedupeKey, result.eventId]))) {
      console.log('[flatpay webhook] duplicate event; already processed', {
        webhookId: result.webhookId,
        eventId: result.eventId,
      })
      return Response.json({ ok: true, applied: false, reason: 'duplicate_event' })
    }

    const outcome = await applyPaymentWebhook(payload, result)

    console.log('[flatpay webhook] processed', {
      eventType: result.eventType,
      mappedStatus: result.status,
      orderLookupKey: result.orderId || result.sessionId || result.paymentReference,
      orderId: outcome.orderId,
      applied: outcome.applied,
      reason: outcome.reason,
    })

    if (outcome.reason === 'order_not_found') {
      console.warn('[flatpay webhook] order not found', {
        invoice: result.orderId,
        sessionId: result.sessionId,
        paymentReference: result.paymentReference,
        hint: 'Charge handle should match sanitized order id; session id is stored as paymentReference',
      })
    }

    if (result.status === 'pending') {
      console.log('[flatpay webhook] no status change for event', {
        eventType: result.eventType,
        hint: 'Only invoice_authorized, invoice_settled and invoice_cancelled change an order',
      })
    }

    // Recorded only after successful processing, so a failed attempt is retried.
    if (dedupeKey) {
      await recordPaymentEvent(payload, {
        eventId: dedupeKey,
        eventType: result.eventType,
        orderId: outcome.orderId,
        outcome: outcome.applied ? 'applied' : (outcome.reason ?? 'not_applied'),
      })
    }

    return Response.json({ ok: true, ...outcome })
  } catch (err) {
    if (err instanceof InvalidWebhookPayloadError) {
      console.warn('[flatpay webhook] malformed body', { error: err.message })
      return Response.json(INVALID_BODY, { status: 400 })
    }

    console.error('[flatpay webhook] error', err)

    if (err instanceof Error && err.message.includes('signature')) {
      return Response.json(
        {
          error: 'Invalid signature',
          hint: 'Check FLATPAY_WEBHOOK_SECRET matches Frisbii webhook Secret key',
        },
        { status: 401 },
      )
    }

    return Response.json({ error: 'Webhook processing failed' }, { status: 500 })
  }
}
