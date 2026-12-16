import { createLogger } from '@/lib/log'
import { appendPaymentAlert } from '@/lib/orders/apply-payment-webhook'
import { cancelOrderPaymentSession } from '@/lib/orders/cancel-payment-link'
import { getPayloadClient } from '@/lib/payload'
import { getPaymentGateway } from '@/lib/payment'
import { isSuccessfulChargeState, orderHandleFromId } from '@/lib/payment/frisbii'
import type { Order } from '@/payload-types'

const log = createLogger('manual-paid')

/**
 * After an operator marks an order paid by hand (paid by other means), withdraw
 * the Frisbii checkout session so the customer cannot pay a second time
 * (audit item 2). Runs after commit. If the gateway shows the charge already
 * authorised or settled, the customer did pay online: the session is kept and
 * the situation is logged, since a manual "paid" then usually means a double
 * payment the operator should check.
 */
export async function releaseGatewaySessionAfterManualPaid(order: Order): Promise<void> {
  const charge = await getPaymentGateway().getCharge(orderHandleFromId(order.id))
  if (charge && isSuccessfulChargeState(charge.state)) {
    log.warn('order marked paid by hand but the online charge is also paid; session kept', {
      orderId: order.id,
      orderNumber: order.orderNumber,
      chargeState: charge.state,
    })
    const payload = await getPayloadClient()
    await payload.update({
      collection: 'orders',
      id: order.id,
      depth: 0,
      context: { skipStatusEmail: true, systemTransition: true },
      data: {
        paymentAlert: appendPaymentAlert(
          order.paymentAlert,
          `Marked paid by hand, but the online charge is also ${charge.state} at Frisbii. Check for a double payment and refund one if so.`,
        ),
      },
    })
    return
  }

  const result = await cancelOrderPaymentSession(order)
  if (!result.ok) {
    log.error('could not withdraw the payment session after manual paid', {
      orderId: order.id,
      error: result.error,
    })
    return
  }
  log.info('payment session withdrawn after manual paid', {
    orderId: order.id,
    sessionCancelled: result.sessionCancelled,
    sessionNotFound: result.sessionNotFound,
  })
}
