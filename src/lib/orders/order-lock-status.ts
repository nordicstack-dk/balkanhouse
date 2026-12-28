import { ORDER_STATUS, type OrderStatus } from '@/lib/contracts'
import type { Order } from '@/payload-types'

/**
 * When an order's amounts are frozen. Kept apart from order-financial-lock.ts
 * (which imports Payload's server code) so the admin form can ask the same
 * question in the browser.
 */
export const FINANCIALLY_LOCKED_ORDER_STATUSES = [
  ORDER_STATUS.PAID,
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.CANCELLED,
] as const satisfies readonly OrderStatus[]

export type FinanciallyLockedOrderStatus = (typeof FINANCIALLY_LOCKED_ORDER_STATUSES)[number]

export function isOrderFinanciallyLocked(status: OrderStatus | null | undefined): boolean {
  return (
    status != null &&
    FINANCIALLY_LOCKED_ORDER_STATUSES.includes(status as FinanciallyLockedOrderStatus)
  )
}

/**
 * Whether an order's financial fields are frozen: after payment, shipping or
 * cancellation, and also while a payment link is live (awaiting_payment with a
 * gateway session), because the amount was fixed at Frisbii when the link was
 * created (audit item 3). The operator uses "Cancel payment link" first.
 */
export function isOrderFinanciallyLockedDoc(
  doc?: Pick<Order, 'status' | 'paymentReference'> | null,
): boolean {
  if (!doc) return false
  if (isOrderFinanciallyLocked(doc.status)) return true
  return doc.status === ORDER_STATUS.AWAITING_PAYMENT && Boolean(doc.paymentReference?.trim())
}
