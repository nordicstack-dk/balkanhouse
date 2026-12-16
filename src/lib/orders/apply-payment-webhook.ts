import { ORDER_STATUS } from '@/lib/contracts'
import { sendOrderCancelled, sendPaymentConfirmed } from '@/lib/email/send-order-email'
import { createLogger } from '@/lib/log'
import { getPaymentGateway } from '@/lib/payment'
import {
  dkkToMinorUnits,
  isCancelledChargeState,
  isSuccessfulChargeState,
  orderHandleFromId,
} from '@/lib/payment/frisbii'
import type { ChargeInfo, PaymentWebhookResult } from '@/lib/payment/types'
import type { Payload } from 'payload'
import type { Order } from '@/payload-types'

const log = createLogger('payment-webhook')

function parseOrderId(value: string): number | null {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && String(parsed) === value ? parsed : null
}

async function findOrderForWebhook(
  payload: Payload,
  result: PaymentWebhookResult,
): Promise<Order | null> {
  const invoice = result.orderId.trim()

  // Primary, canonical match: the Frisbii `invoice` is the numeric order id
  // (orderHandleFromId(order.id)). Matching by id is reliable and avoids the
  // session-id vs payment_method_reference confusion that previously rejected
  // legitimate paid webhooks (audit F5, decision 2a).
  const byId = invoice ? parseOrderId(invoice) : null
  if (byId !== null) {
    try {
      return (await payload.findByID({
        collection: 'orders',
        id: byId,
        depth: 0,
      })) as Order
    } catch {
      // fall through to reference-based lookups
    }
  }

  // Fallbacks for reference-based routing / non-numeric invoices.
  const sessionId = result.sessionId?.trim() ?? result.paymentReference.trim()
  if (sessionId) {
    const bySession = await payload.find({
      collection: 'orders',
      where: { paymentReference: { equals: sessionId } },
      limit: 1,
      depth: 0,
    })
    if (bySession.docs[0]) {
      return bySession.docs[0] as Order
    }
  }

  if (invoice) {
    const byReference = await payload.find({
      collection: 'orders',
      where: { paymentReference: { equals: invoice } },
      limit: 1,
      depth: 0,
    })
    if (byReference.docs[0]) {
      return byReference.docs[0] as Order
    }
  }

  return null
}

export type ApplyPaymentOptions = {
  /**
   * The charge as already fetched from the gateway by the caller (return page,
   * expiry cron, cancel-link). `null` means the gateway has no such charge.
   * When omitted, the charge is fetched here.
   */
  charge?: ChargeInfo | null
  /** Override the gateway lookup (tests). */
  getCharge?: (orderHandle: string) => Promise<ChargeInfo | null>
}

export type ApplyPaymentOutcome = {
  applied: boolean
  orderId?: number
  reason?: string
}

/** Append a dated line to an order's payment alert, keeping earlier lines. */
export function appendPaymentAlert(existing: string | null | undefined, message: string): string {
  const line = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC: ${message}`
  return existing?.trim() ? `${existing.trim()}\n${line}` : line
}

/**
 * The amount the order expects to be charged, in øre: the amount sent with the
 * payment link when recorded, otherwise the order total.
 */
export function expectedChargeMinor(order: Pick<Order, 'totalDkk' | 'paymentAmountDkk'>): number {
  const amount =
    typeof order.paymentAmountDkk === 'number' ? order.paymentAmountDkk : order.totalDkk
  return dkkToMinorUnits(amount)
}

function formatMinor(minor: number): string {
  return `${(minor / 100).toFixed(2)} kr`
}

async function fetchCharge(
  order: Order,
  options: ApplyPaymentOptions,
): Promise<ChargeInfo | null> {
  if (options.charge !== undefined) return options.charge
  const getCharge =
    options.getCharge ?? ((handle: string) => getPaymentGateway().getCharge(handle))
  // A gateway error propagates: the webhook answers 500 and Frisbii retries.
  return getCharge(orderHandleFromId(order.id))
}

async function notifyAfterCommit(
  payload: Payload,
  order: Order,
  kind: 'paid' | 'cancelled',
): Promise<void> {
  // Post-commit, best-effort: a Resend hiccup must not fail the (already
  // committed) status change or make the webhook retry a write that succeeded.
  // Awaited, not deferred: the webhook route and the cron are plain requests,
  // and the confirmation page keeps this whole chain alive with after() (item 20).
  const send = kind === 'paid' ? sendPaymentConfirmed : sendOrderCancelled
  await send(order, { payload }).catch((err) => {
    log.error('status email failed (order already updated)', { orderId: order.id, to: kind, err })
  })
}

async function flagOrder(
  payload: Payload,
  order: Order,
  message: string,
  reason: string,
): Promise<ApplyPaymentOutcome> {
  log.error('payment needs attention', { orderId: order.id, orderNumber: order.orderNumber, reason, message })
  if (order.paymentAlert?.includes(message)) {
    return { applied: false, orderId: order.id, reason }
  }
  await payload.update({
    collection: 'orders',
    id: order.id,
    depth: 0,
    context: { skipStatusEmail: true, systemTransition: true },
    data: { paymentAlert: appendPaymentAlert(order.paymentAlert, message) },
  })
  return { applied: false, orderId: order.id, reason }
}

async function applyPaid(
  payload: Payload,
  order: Order,
  charge: ChargeInfo,
  result: PaymentWebhookResult,
): Promise<ApplyPaymentOutcome> {
  if (order.status === ORDER_STATUS.PAID) {
    return { applied: false, orderId: order.id, reason: 'already_in_status' }
  }
  if (order.status === ORDER_STATUS.SHIPPED) {
    return { applied: false, orderId: order.id, reason: 'already_progressed' }
  }
  if (order.status !== ORDER_STATUS.AWAITING_PAYMENT) {
    // Money was secured for an order that is no longer open for payment
    // (cancelled, or the link was withdrawn). Never revive it silently: the
    // customer may already have the cancellation email. Flag it for the
    // operator to refund or reinstate (audit item 1).
    return flagOrder(
      payload,
      order,
      `Payment ${charge.state} at Frisbii (${charge.amountMinor != null ? formatMinor(charge.amountMinor) : 'amount unknown'}) while the order is "${order.status}". Refund it in Frisbii or reinstate the order.`,
      'paid_for_inactive_order',
    )
  }

  // Amount check (audit item 3): flag a mismatch, never refuse the payment.
  const expected = expectedChargeMinor(order)
  const amountMismatch = charge.amountMinor != null && charge.amountMinor !== expected
  if (amountMismatch) {
    log.error('charged amount differs from order', {
      orderId: order.id,
      expectedMinor: expected,
      chargedMinor: charge.amountMinor,
    })
  }

  // Conditional (optimistic-concurrency) update: only write if the row is STILL
  // in the status we validated against. The Frisbii webhook and the return-URL
  // verification can fire near-simultaneously for one order, and webhooks are
  // delivered at-least-once. Keyed on the expected status, only one UPDATE
  // matches; a concurrent/replayed apply matches zero rows and is a no-op, so
  // there is no duplicate paid transition or email (audit F4 / F12).
  const updateResult = await payload.update({
    collection: 'orders',
    where: {
      id: { equals: order.id },
      status: { equals: ORDER_STATUS.AWAITING_PAYMENT },
    },
    // The status email is sent after commit (below), not from the afterChange
    // hook inside this transaction.
    context: { skipStatusEmail: true, systemTransition: true },
    data: {
      status: ORDER_STATUS.PAID,
      paidAt: new Date().toISOString(),
      // Prefer the reference we already stored (the checkout session id) so a
      // later cancel still resolves; only fill from the event if empty.
      paymentReference: order.paymentReference || result.paymentReference,
      ...(amountMismatch
        ? {
            paymentAlert: appendPaymentAlert(
              order.paymentAlert,
              `Frisbii charged ${formatMinor(charge.amountMinor as number)} but the order expects ${formatMinor(expected)}. Check the order and refund or collect the difference.`,
            ),
          }
        : {}),
    },
  })

  const updated = (updateResult.docs?.[0] ?? null) as Order | null
  if (!updated) {
    return { applied: false, orderId: order.id, reason: 'already_applied' }
  }

  await notifyAfterCommit(payload, updated, 'paid')
  return { applied: true, orderId: order.id }
}

async function applyCancelled(
  payload: Payload,
  order: Order,
  result: PaymentWebhookResult,
): Promise<ApplyPaymentOutcome> {
  // A gateway cancellation may only close an order that is still waiting for
  // this payment. Paid and shipped orders are never cancelled by a webhook: a
  // late or out-of-order cancel event must not undo a sale (audit item 1).
  if (order.status !== ORDER_STATUS.AWAITING_PAYMENT) {
    const reason =
      order.status === ORDER_STATUS.CANCELLED
        ? 'already_in_status'
        : order.status === ORDER_STATUS.PAID
          ? 'paid_order_protected'
          : order.status === ORDER_STATUS.SHIPPED
            ? 'shipped_order_protected'
            : 'invalid_transition'
    return { applied: false, orderId: order.id, reason }
  }

  const eventSession = result.sessionId?.trim()
  const orderSession = order.paymentReference?.trim()
  if (eventSession && orderSession && eventSession !== orderSession) {
    // The event belongs to an older payment session (the link was re-sent).
    return { applied: false, orderId: order.id, reason: 'reference_mismatch' }
  }

  const updateResult = await payload.update({
    collection: 'orders',
    where: {
      id: { equals: order.id },
      status: { equals: ORDER_STATUS.AWAITING_PAYMENT },
    },
    context: { skipStatusEmail: true, systemTransition: true },
    data: { status: ORDER_STATUS.CANCELLED },
  })

  const updated = (updateResult.docs?.[0] ?? null) as Order | null
  if (!updated) {
    return { applied: false, orderId: order.id, reason: 'already_applied' }
  }

  await notifyAfterCommit(payload, updated, 'cancelled')
  return { applied: true, orderId: order.id }
}

/**
 * Apply a payment signal (gateway webhook, return-page verification, expiry
 * cron) to its order.
 *
 * The event only says *that* something happened. What is written follows the
 * charge state confirmed server-to-server with the gateway (audit item 16), so
 * a forged, replayed or out-of-order event cannot move an order on its own:
 * - paid is applied only when the charge is authorised or settled;
 * - cancelled only when the charge is cancelled, the order is still
 *   awaiting_payment and the session matches;
 * - a cancel event for a charge that is in fact paid is applied as paid.
 */
export async function applyPaymentWebhook(
  payload: Payload,
  result: PaymentWebhookResult,
  options: ApplyPaymentOptions = {},
): Promise<ApplyPaymentOutcome> {
  const order = await findOrderForWebhook(payload, result)
  if (!order) {
    return { applied: false, reason: 'order_not_found' }
  }

  if (result.status === 'pending') {
    if (result.eventType?.toLowerCase().includes('failed')) {
      log.warn('charge attempt failed; order stays open for a retry', {
        orderId: order.id,
        eventType: result.eventType,
      })
    }
    return { applied: false, orderId: order.id, reason: 'no_status_change' }
  }

  const charge = await fetchCharge(order, options)
  const chargeState = charge?.state ?? null

  if (charge && isSuccessfulChargeState(chargeState)) {
    if (result.status === 'cancelled') {
      log.warn('cancel event for a charge that is paid at the gateway; applying paid', {
        orderId: order.id,
        eventType: result.eventType,
        chargeState,
      })
    }
    return applyPaid(payload, order, charge, result)
  }

  if (result.status === 'paid') {
    log.warn('paid event not confirmed by the gateway; ignored', {
      orderId: order.id,
      eventType: result.eventType,
      chargeState,
    })
    return { applied: false, orderId: order.id, reason: 'charge_not_paid' }
  }

  // result.status === 'cancelled'
  if (!isCancelledChargeState(chargeState)) {
    log.warn('cancel event not confirmed by the gateway; ignored', {
      orderId: order.id,
      eventType: result.eventType,
      chargeState,
    })
    return { applied: false, orderId: order.id, reason: 'charge_not_cancelled' }
  }

  return applyCancelled(payload, order, result)
}
