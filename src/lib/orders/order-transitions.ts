import { ValidationError } from 'payload'

import { ORDER_STATUS, type OrderStatus } from '@/lib/contracts'

const S = ORDER_STATUS

/**
 * Status changes an operator may make by saving the order form (audit item 6).
 *
 * - awaiting_confirmation → awaiting_payment happens only through "Send
 *   payment link", which creates the gateway session.
 * - awaiting_payment → awaiting_confirmation happens only through "Cancel
 *   payment link", which withdraws the session first.
 * - awaiting_payment → cancelled is not offered directly: withdraw the link
 *   first, so a customer cannot pay a cancelled order.
 * - awaiting_payment → paid is the manual "paid by other means" case (item 2).
 * - Nothing leaves cancelled.
 */
const ADMIN_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  [S.AWAITING_CONFIRMATION]: [S.CANCELLED],
  [S.AWAITING_PAYMENT]: [S.PAID],
  [S.PAID]: [S.SHIPPED, S.CANCELLED],
  [S.SHIPPED]: [S.CANCELLED],
  [S.CANCELLED]: [],
}

/** Transitions made by server code (endpoints, webhook, return page, cron). */
const SYSTEM_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  [S.AWAITING_CONFIRMATION]: [S.AWAITING_PAYMENT, S.CANCELLED],
  [S.AWAITING_PAYMENT]: [S.PAID, S.CANCELLED, S.AWAITING_CONFIRMATION],
  [S.PAID]: [S.SHIPPED, S.CANCELLED],
  [S.SHIPPED]: [S.CANCELLED],
  [S.CANCELLED]: [],
}

const HINTS: Partial<Record<`${OrderStatus}>${OrderStatus}`, string>> = {
  [`${S.AWAITING_CONFIRMATION}>${S.AWAITING_PAYMENT}`]:
    'Use "Send payment link" on the Payment tab to move the order to awaiting payment.',
  [`${S.AWAITING_PAYMENT}>${S.AWAITING_CONFIRMATION}`]:
    'Use "Cancel payment link" on the Payment tab to withdraw the link.',
  [`${S.AWAITING_PAYMENT}>${S.CANCELLED}`]:
    'Use "Cancel payment link" on the Payment tab first, so the customer can no longer pay, then cancel the order.',
}

export function isAllowedOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
  options: { system?: boolean } = {},
): boolean {
  if (from === to) return true
  const table = options.system ? SYSTEM_TRANSITIONS : ADMIN_TRANSITIONS
  return table[from]?.includes(to) ?? false
}

/** Throws a ValidationError on the status field for a disallowed change. */
export function assertOrderStatusTransition(
  from: OrderStatus | null | undefined,
  to: OrderStatus | null | undefined,
  options: { system?: boolean } = {},
): void {
  if (!from || !to || isAllowedOrderTransition(from, to, options)) return

  throw new ValidationError({
    collection: 'orders',
    errors: [
      {
        path: 'status',
        message:
          HINTS[`${from}>${to}`] ??
          `An order cannot go from "${from}" to "${to}".`,
      },
    ],
  })
}
