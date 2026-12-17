import { describe, it, expect } from 'vitest'

import { cartLineOriginalTotal, cartLineTotal, cartSavings, cartSubtotal, hasPromo } from '@/lib/cart'
import { computeLineTotalDkk, computeOrderTotals } from '@/lib/orders/order-totals'
import { applyPromo, toOre } from '@/lib/pricing'
import {
  getPromoPercentForProduct,
  isPromotionActive,
  sortPromotions,
} from '@/lib/promotions'
import type { Promotion } from '@/payload-types'

describe('integer-øre money math (audit item 10)', () => {
  it('rounds half-øre promo prices up instead of down', () => {
    expect(applyPromo(1.15, 10)).toBe(1.04) // true value 1.035
    expect(applyPromo(10.075, 0)).toBe(10.075) // no promo: price untouched
    expect(applyPromo(99.95, 25)).toBe(74.96) // 74.9625
    expect(applyPromo(100, 100)).toBe(0)
  })

  it('converts DKK to øre without float drift', () => {
    expect(toOre(10.075)).toBe(1008)
    expect(toOre(1.005)).toBe(101)
    expect(toOre(0.1 + 0.2)).toBe(30)
  })

  it('computes line totals and order totals in øre', () => {
    expect(computeLineTotalDkk(0.1, 3)).toBe(0.3)
    expect(computeLineTotalDkk(19.99, 7)).toBe(139.93)
    const totals = computeOrderTotals({
      lineItems: [
        { unitPriceDkk: 0.1, quantity: 1 },
        { unitPriceDkk: 0.2, quantity: 1 },
      ],
      shippingCostDkk: 0.1,
      discountDkk: 0,
    })
    expect(totals.subtotalDkk).toBe(0.3)
    expect(totals.totalDkk).toBe(0.4)
  })

  it('keeps the cart subtotal on the same math as the order', () => {
    const items = [
      { productId: 1, sku: 'a', title: 'a', quantity: 3, priceDkk: 1.15, unit: 'piece', promoPercent: 10 },
    ] as never
    expect(cartSubtotal(items)).toBe(3.12)
    expect(computeOrderTotals({ lineItems: [{ unitPriceDkk: applyPromo(1.15, 10), quantity: 3 }] }).totalDkk).toBe(3.12)
  })
})

const promo = (id: number, percentOff: number, startDate: string, endDate: string, products: number[]) =>
  ({ id, name: `p${id}`, percentOff, startDate, endDate, products }) as unknown as Promotion

describe('promotion dates and choice (audit item 8)', () => {
  // Payload's dayOnly picker stores the chosen day at 12:00.
  const p = promo(1, 20, '2026-12-10T12:00:00.000Z', '2026-12-20T12:00:00.000Z', [7])

  it('is live from the start of the first day (Copenhagen)', () => {
    expect(isPromotionActive(p, new Date('2026-12-09T22:59:00Z'))).toBe(false) // 23:59 on the 9th
    expect(isPromotionActive(p, new Date('2026-12-09T23:00:00Z'))).toBe(true) // 00:00 on the 10th
    expect(isPromotionActive(p, new Date('2026-12-10T08:00:00Z'))).toBe(true) // morning, before noon
  })

  it('stays live until the end of the last day, not noon', () => {
    expect(isPromotionActive(p, new Date('2026-12-20T15:00:00Z'))).toBe(true)
    expect(isPromotionActive(p, new Date('2026-12-20T22:59:00Z'))).toBe(true) // 23:59 on the 20th
    expect(isPromotionActive(p, new Date('2026-12-20T23:00:00Z'))).toBe(false) // 00:00 on the 21st
  })

  it('handles summer time', () => {
    const summer = promo(2, 10, '2026-07-01T12:00:00.000Z', '2026-07-01T12:00:00.000Z', [7])
    expect(isPromotionActive(summer, new Date('2026-06-30T22:00:00Z'))).toBe(true) // 00:00 CEST
    expect(isPromotionActive(summer, new Date('2026-07-01T21:59:00Z'))).toBe(true)
    expect(isPromotionActive(summer, new Date('2026-07-01T22:00:00Z'))).toBe(false)
  })

  it('picks the highest discount regardless of order', () => {
    const low = promo(3, 10, '2026-12-01T12:00:00Z', '2026-12-31T12:00:00Z', [7, 8])
    const high = promo(4, 30, '2026-12-01T12:00:00Z', '2026-12-31T12:00:00Z', [7])
    expect(getPromoPercentForProduct(7, [low, high])).toBe(30)
    expect(getPromoPercentForProduct(7, [high, low])).toBe(30)
    expect(getPromoPercentForProduct(8, [high, low])).toBe(10)
    expect(getPromoPercentForProduct(9, [high, low])).toBeNull()
    expect(sortPromotions([low, high]).map((x) => x.id)).toEqual([4, 3])
  })
})

describe('cart promotion display', () => {
  const salami = { productId: 2, sku: 'BH-002', title: 'Salam', quantity: 2, priceDkk: 45.9, unit: 'piece', promoPercent: 25 }
  const water = { productId: 1, sku: 'BH-001', title: 'Apa', quantity: 3, priceDkk: 14.5, unit: 'piece', promoPercent: null }

  it('shows the original and the paid line totals for a discounted line', () => {
    expect(hasPromo(salami as never)).toBe(true)
    expect(cartLineOriginalTotal(salami as never)).toBe(91.8)
    expect(cartLineTotal(salami as never)).toBe(68.86)
  })

  it('shows no original price for a full-price line', () => {
    expect(hasPromo(water as never)).toBe(false)
    expect(hasPromo({ ...water, promoPercent: 0 } as never)).toBe(false)
    expect(cartLineOriginalTotal(water as never)).toBe(cartLineTotal(water as never))
  })

  it('adds up the savings, and the savings plus the subtotal give the full price', () => {
    const items = [salami, water] as never
    expect(cartSavings(items)).toBe(22.94)
    expect(cartSubtotal(items) + cartSavings(items)).toBeCloseTo(91.8 + 43.5, 2)
    expect(cartSavings([water] as never)).toBe(0)
  })
})
