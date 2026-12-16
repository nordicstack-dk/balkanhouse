import { ORDER_STATUS } from '@/lib/contracts'
import { createLogger } from '@/lib/log'
import { applyPaymentWebhook } from '@/lib/orders/apply-payment-webhook'
import { getPaymentGateway, type PaymentGateway } from '@/lib/payment'
import { isSuccessfulChargeState, orderHandleFromId } from '@/lib/payment/frisbii'
import type { ChargeInfo } from '@/lib/payment/types'
import { getPayloadClient } from '@/lib/payload'
import type { Order } from '@/payload-types'

const log = createLogger('cancel-payment-link')

export type CancelOrderPaymentSessionResult =
  | {
      ok: true
      sessionCancelled: boolean
      sessionNotFound: boolean
    }
  | {
      ok: false
      error: string
    }

/**
 * Cancel the Frisbii checkout session for an order when paymentReference is set.
 * A 404 from the gateway is treated as already expired/deleted.
 */
export async function cancelOrderPaymentSession(
  order: Order,
  gateway: PaymentGateway = getPaymentGateway(),
): Promise<CancelOrderPaymentSessionResult> {
  const sessionId = order.paymentReference?.trim()
  if (!sessionId) {
    return { ok: true, sessionCancelled: false, sessionNotFound: false }
  }

  const cancelResult = await gateway.cancelPaymentSession(sessionId)

  if (cancelResult.ok) {
    return { ok: true, sessionCancelled: true, sessionNotFound: false }
  }

  if (cancelResult.notFound) {
    return { ok: true, sessionCancelled: false, sessionNotFound: true }
  }

  return { ok: false, error: cancelResult.error }
}

export type CancelPaymentLinkResult =
  | {
      ok: true
      order: Order
      sessionCancelled: boolean
      sessionNotFound: boolean
    }
  | {
      ok: false
      error: string
      status: number
    }

/**
 * Cancel an active payment link so the order can be edited and a new link sent.
 *
 * Calls Frisbii Checkout API `DELETE /v1/session/{id}` when paymentReference
 * is set (see https://docs.frisbii.com/reference/deletesession). A 404 is
 * treated as already expired/deleted. Local fields are always cleared and status
 * reverts to awaiting_confirmation.
 */
export async function cancelPaymentLink(
  orderId: number | string,
): Promise<CancelPaymentLinkResult> {
  const payload = await getPayloadClient()

  log.info('requested', { orderId })

  let order: Order
  try {
    order = (await payload.findByID({
      collection: 'orders',
      id: orderId,
    })) as Order
  } catch {
    log.warn('rejected', { orderId, reason: 'order_not_found' })
    return { ok: false, error: 'Order not found', status: 404 }
  }

  if (order.status !== ORDER_STATUS.AWAITING_PAYMENT) {
    log.warn('rejected', { orderId, reason: 'wrong_status', status: order.status })
    return {
      ok: false,
      error: `Order must be in "${ORDER_STATUS.AWAITING_PAYMENT}" status (current: ${order.status})`,
      status: 400,
    }
  }

  // The customer may have paid on this link already, with the webhook missed
  // or delayed. Ask the gateway before withdrawing the link; if the charge is
  // authorised or settled, record the payment instead (audit item 5).
  const chargeHandle = orderHandleFromId(order.id)
  let charge: ChargeInfo | null
  try {
    charge = await getPaymentGateway().getCharge(chargeHandle)
  } catch (err) {
    log.error('charge check failed', { orderId, err })
    return {
      ok: false,
      error: 'Could not check the payment state at Frisbii. Try again in a minute.',
      status: 502,
    }
  }

  if (charge && isSuccessfulChargeState(charge.state)) {
    const outcome = await applyPaymentWebhook(
      payload,
      {
        orderId: chargeHandle,
        paymentReference: order.paymentReference ?? chargeHandle,
        status: 'paid',
        eventType: 'cancel_link_charge_check',
      },
      { charge },
    )
    log.warn('rejected: customer already paid', { orderId, chargeState: charge.state, outcome })
    return {
      ok: false,
      error:
        'The customer has already paid on this link, so it was not cancelled. The order is now marked as paid; reload the page.',
      status: 409,
    }
  }

  const sessionResult = await cancelOrderPaymentSession(order)
  if (!sessionResult.ok) {
    log.error('gateway session cancel failed', { orderId, error: sessionResult.error })
    return {
      ok: false,
      error: sessionResult.error,
      status: 502,
    }
  }

  // Conditional: only revert while the order is still awaiting payment, so a
  // payment that lands between the read above and this write is never undone
  // (audit item 5).
  const updateResult = await payload.update({
    collection: 'orders',
    where: {
      id: { equals: order.id },
      status: { equals: ORDER_STATUS.AWAITING_PAYMENT },
    },
    context: { systemTransition: true },
    data: {
      status: ORDER_STATUS.AWAITING_CONFIRMATION,
      paymentLinkUrl: null,
      paymentReference: null,
      paymentLinkSentAt: null,
      paymentAmountDkk: null,
    },
  })
  const updated = updateResult.docs[0] as Order | undefined
  if (!updated) {
    log.warn('rejected: status changed while cancelling', { orderId })
    return {
      ok: false,
      error:
        'The order changed while the link was being cancelled (it may have just been paid). Reload the page.',
      status: 409,
    }
  }

  log.info('cancelled', {
    orderId: updated.id,
    orderNumber: updated.orderNumber,
    sessionCancelled: sessionResult.sessionCancelled,
    sessionNotFound: sessionResult.sessionNotFound,
  })

  return {
    ok: true,
    order: updated,
    sessionCancelled: sessionResult.sessionCancelled,
    sessionNotFound: sessionResult.sessionNotFound,
  }
}
