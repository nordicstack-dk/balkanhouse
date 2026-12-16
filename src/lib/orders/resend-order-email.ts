import { EMAIL_STATUS, EMAIL_TYPE, ORDER_STATUS } from '@/lib/contracts'
import {
  sendOrderCancelled,
  sendOrderReceived,
  sendOrderShipped,
  sendPaymentConfirmed,
  sendPaymentLink,
  type SendOrderEmailResult,
} from '@/lib/email/send-order-email'
import { createLogger } from '@/lib/log'
import type { Payload } from 'payload'
import type { Order, OrderEmail } from '@/payload-types'

const log = createLogger('resend-email')

export type ResendOrderEmailResult =
  | { ok: true }
  | { ok: false; error: string; status: number }

const RESENDABLE = new Set<string>([EMAIL_STATUS.FAILED, EMAIL_STATUS.BOUNCED])

/**
 * Send a failed or bounced order email again (audit item 19) and mark the old
 * row resolved when the new send succeeds. The email is rebuilt from the
 * order's current data, so a corrected customer address is used.
 */
export async function resendOrderEmail(
  payload: Payload,
  orderId: number | string,
  emailId: number | string,
): Promise<ResendOrderEmailResult> {
  let row: OrderEmail
  try {
    row = (await payload.findByID({ collection: 'order-emails', id: emailId, depth: 0 })) as OrderEmail
  } catch {
    return { ok: false, error: 'Email record not found', status: 404 }
  }
  const rowOrderId = typeof row.order === 'object' && row.order ? row.order.id : row.order
  if (String(rowOrderId) !== String(orderId)) {
    return { ok: false, error: 'Email record does not belong to this order', status: 400 }
  }
  if (!RESENDABLE.has(row.status) || row.resolvedAt) {
    return { ok: false, error: 'Only an unresolved failed or bounced email can be resent', status: 400 }
  }

  let order: Order
  try {
    order = (await payload.findByID({ collection: 'orders', id: orderId, depth: 0 })) as Order
  } catch {
    return { ok: false, error: 'Order not found', status: 404 }
  }

  let result: SendOrderEmailResult
  switch (row.emailType) {
    case EMAIL_TYPE.ORDER_RECEIVED:
      result = await sendOrderReceived(order, { payload })
      break
    case EMAIL_TYPE.PAYMENT_LINK:
      if (order.status !== ORDER_STATUS.AWAITING_PAYMENT || !order.paymentLinkUrl) {
        return {
          ok: false,
          error: 'The payment link is no longer live. Send a new link instead.',
          status: 400,
        }
      }
      result = await sendPaymentLink(order, order.paymentLinkUrl, { payload })
      break
    case EMAIL_TYPE.PAYMENT_CONFIRMED:
      result = await sendPaymentConfirmed(order, { payload })
      break
    case EMAIL_TYPE.ORDER_SHIPPED:
      result = await sendOrderShipped(order, { payload })
      break
    case EMAIL_TYPE.ORDER_CANCELLED:
      result = await sendOrderCancelled(order, { payload })
      break
    default:
      return { ok: false, error: 'Unknown email type', status: 400 }
  }

  if (!result.ok) {
    log.warn('resend failed', { orderId: order.id, emailId: row.id, error: result.error })
    return { ok: false, error: `Resend failed: ${result.error}`, status: 502 }
  }

  await payload.update({
    collection: 'order-emails',
    id: row.id,
    data: { resolvedAt: new Date().toISOString() },
  })
  log.info('resent', { orderId: order.id, emailId: row.id, emailType: row.emailType })
  return { ok: true }
}
