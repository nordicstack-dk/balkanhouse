import { describe, it, expect } from 'vitest'

import { ORDER_STATUS as S } from '@/lib/contracts'
import { assertOrderStatusTransition, isAllowedOrderTransition } from '@/lib/orders/order-transitions'

describe('order status transitions (audit item 6)', () => {
  it('allows the operator forward moves', () => {
    expect(isAllowedOrderTransition(S.AWAITING_PAYMENT, S.PAID)).toBe(true)
    expect(isAllowedOrderTransition(S.PAID, S.SHIPPED)).toBe(true)
    expect(isAllowedOrderTransition(S.PAID, S.CANCELLED)).toBe(true)
    expect(isAllowedOrderTransition(S.SHIPPED, S.CANCELLED)).toBe(true)
    expect(isAllowedOrderTransition(S.AWAITING_CONFIRMATION, S.CANCELLED)).toBe(true)
  })

  it('treats an unchanged status as allowed', () => {
    expect(isAllowedOrderTransition(S.CANCELLED, S.CANCELLED)).toBe(true)
  })

  it('closes the escape route shipped → awaiting_confirmation', () => {
    expect(isAllowedOrderTransition(S.SHIPPED, S.AWAITING_CONFIRMATION)).toBe(false)
    expect(isAllowedOrderTransition(S.PAID, S.AWAITING_PAYMENT)).toBe(false)
    expect(isAllowedOrderTransition(S.SHIPPED, S.AWAITING_CONFIRMATION, { system: true })).toBe(
      false,
    )
  })

  it('keeps link moves for the endpoints only', () => {
    expect(isAllowedOrderTransition(S.AWAITING_CONFIRMATION, S.AWAITING_PAYMENT)).toBe(false)
    expect(
      isAllowedOrderTransition(S.AWAITING_CONFIRMATION, S.AWAITING_PAYMENT, { system: true }),
    ).toBe(true)
    expect(isAllowedOrderTransition(S.AWAITING_PAYMENT, S.AWAITING_CONFIRMATION)).toBe(false)
    expect(
      isAllowedOrderTransition(S.AWAITING_PAYMENT, S.AWAITING_CONFIRMATION, { system: true }),
    ).toBe(true)
  })

  it('requires withdrawing the link before an operator cancels an unpaid order', () => {
    expect(() => assertOrderStatusTransition(S.AWAITING_PAYMENT, S.CANCELLED)).toThrow()
    expect(() =>
      assertOrderStatusTransition(S.AWAITING_PAYMENT, S.CANCELLED, { system: true }),
    ).not.toThrow()
  })

  it('lets nothing leave cancelled', () => {
    for (const to of [S.AWAITING_CONFIRMATION, S.AWAITING_PAYMENT, S.PAID, S.SHIPPED]) {
      expect(isAllowedOrderTransition(S.CANCELLED, to)).toBe(false)
      expect(isAllowedOrderTransition(S.CANCELLED, to, { system: true })).toBe(false)
    }
  })
})
