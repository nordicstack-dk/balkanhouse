import { describe, it, expect } from 'vitest'

import { deliveryCostDkk } from '@/lib/business-info'
import { nextAutoShippingCost } from '@/lib/orders/auto-shipping-cost'
import {
  computeLineTotalDkk,
  computeOrderTotals,
  normalizeLineItem,
  orderTotalsBreakdown,
  orderTotalsInputFromFormState,
} from '@/lib/orders/order-totals'

describe('computeLineTotalDkk', () => {
  it('multiplies and rounds to 2 decimals', () => {
    expect(computeLineTotalDkk(10, 3)).toBe(30)
    expect(computeLineTotalDkk(19.95, 2)).toBe(39.9)
    expect(computeLineTotalDkk(0.1, 3)).toBe(0.3)
  })
})

describe('computeOrderTotals', () => {
  it('sums line totals into subtotal and total', () => {
    const totals = computeOrderTotals({
      lineItems: [
        { unitPriceDkk: 10, quantity: 2 },
        { unitPriceDkk: 5.5, quantity: 3 },
      ],
      shippingCostDkk: 0,
    })
    expect(totals.subtotalDkk).toBe(36.5)
    expect(totals.totalDkk).toBe(36.5)
  })

  it('adds shipping and subtracts discount, never below zero', () => {
    expect(
      computeOrderTotals({
        lineItems: [{ unitPriceDkk: 10, quantity: 1 }],
        shippingCostDkk: 5,
        discountDkk: 2,
      }).totalDkk,
    ).toBe(13)

    expect(
      computeOrderTotals({
        lineItems: [{ unitPriceDkk: 10, quantity: 1 }],
        discountDkk: 999,
      }).totalDkk,
    ).toBe(0)
  })

  it('honors an explicitly overridden line total', () => {
    const [line] = computeOrderTotals({
      lineItems: [{ unitPriceDkk: 10, quantity: 2, lineTotalDkk: 15, lineTotalOverridden: true }],
    }).lineItems
    expect(line.lineTotalDkk).toBe(15)
  })
})

describe('orderTotalsInputFromFormState', () => {
  it('reads line items, shipping and discount out of the admin form state', () => {
    const input = orderTotalsInputFromFormState({
      lineItems: { value: 2, rows: [{}, {}] },
      'lineItems.0.unitPriceDkk': { value: 25.5 },
      'lineItems.0.quantity': { value: 2 },
      'lineItems.0.lineTotalDkk': { value: 51 },
      'lineItems.1.unitPriceDkk': { value: 10 },
      'lineItems.1.quantity': { value: 1 },
      'lineItems.1.lineTotalDkk': { value: 8 },
      'lineItems.1.lineTotalOverridden': { value: true },
      shippingCostDkk: { value: 49 },
      discountDkk: { value: '' },
    })

    const totals = computeOrderTotals(input)
    expect(totals.subtotalDkk).toBe(59)
    expect(totals.totalDkk).toBe(108)
  })

  it('gives zero totals for an empty form and a half-filled line', () => {
    expect(computeOrderTotals(orderTotalsInputFromFormState({}))).toMatchObject({
      subtotalDkk: 0,
      totalDkk: 0,
    })
    expect(
      computeOrderTotals(
        orderTotalsInputFromFormState({
          lineItems: { value: 1, rows: [{}] },
          'lineItems.0.quantity': { value: 3 },
        }),
      ).totalDkk,
    ).toBe(0)
  })
})

describe('normalizeLineItem', () => {
  it('recomputes line total from price x quantity by default', () => {
    expect(normalizeLineItem({ unitPriceDkk: 7, quantity: 3 }).lineTotalDkk).toBe(21)
  })

  it('keeps an overridden total instead of recomputing', () => {
    expect(
      normalizeLineItem({ unitPriceDkk: 7, quantity: 3, lineTotalDkk: 20, lineTotalOverridden: true })
        .lineTotalDkk,
    ).toBe(20)
  })
})

describe('orderTotalsBreakdown', () => {
  it('has nothing to explain on a pickup order without shipping or discount', () => {
    expect(orderTotalsBreakdown({ shippingMethod: 'pickup', shippingCostDkk: 0, discountDkk: 0 })).toMatchObject({
      showShipping: false,
      showDiscount: false,
      hasBreakdown: false,
    })
    expect(orderTotalsBreakdown({}).hasBreakdown).toBe(false)
  })

  it('always shows the delivery row on a delivery order, also when it is free', () => {
    expect(orderTotalsBreakdown({ shippingMethod: 'delivery', shippingCostDkk: 50 })).toMatchObject({
      shippingCostDkk: 50,
      showShipping: true,
      showDiscount: false,
      hasBreakdown: true,
    })
    expect(orderTotalsBreakdown({ shippingMethod: 'delivery', shippingCostDkk: null })).toMatchObject({
      shippingCostDkk: 0,
      showShipping: true,
      hasBreakdown: true,
    })
  })

  it('shows a shipping cost or a discount an admin put on a pickup order', () => {
    expect(orderTotalsBreakdown({ shippingMethod: 'pickup', shippingCostDkk: 20 }).showShipping).toBe(true)
    expect(orderTotalsBreakdown({ shippingMethod: 'pickup', discountDkk: 10 })).toMatchObject({
      discountDkk: 10,
      showShipping: false,
      showDiscount: true,
      hasBreakdown: true,
    })
  })
})

describe('nextAutoShippingCost (admin order form)', () => {
  const settings = { deliveryPriceDkk: 50, freeDeliveryAboveDkk: 400 }

  it('fills a new delivery order that has no shipping cost yet', () => {
    expect(nextAutoShippingCost({ previousExpected: null, expected: 50, current: 0, isNewOrder: true })).toBe(50)
    expect(nextAutoShippingCost({ previousExpected: null, expected: 50, current: '', isNewOrder: true })).toBe(50)
  })

  it('leaves a saved order alone when it is opened', () => {
    expect(nextAutoShippingCost({ previousExpected: null, expected: 50, current: 0, isNewOrder: false })).toBeNull()
    expect(nextAutoShippingCost({ previousExpected: null, expected: 50, current: 30, isNewOrder: false })).toBeNull()
  })

  it('follows the shipping method while the field holds the settings amount', () => {
    // pickup -> delivery
    expect(nextAutoShippingCost({ previousExpected: 0, expected: 50, current: 0, isNewOrder: true })).toBe(50)
    // delivery -> pickup
    expect(nextAutoShippingCost({ previousExpected: 50, expected: 0, current: 50, isNewOrder: false })).toBe(0)
  })

  it('follows the free-delivery threshold as the lines change', () => {
    const before = deliveryCostDkk(settings, 399.99, true)
    const after = deliveryCostDkk(settings, 400, true)
    expect([before, after]).toEqual([50, 0])
    expect(nextAutoShippingCost({ previousExpected: before, expected: after, current: 50, isNewOrder: false })).toBe(0)
    expect(nextAutoShippingCost({ previousExpected: after, expected: before, current: 0, isNewOrder: false })).toBe(50)
  })

  it('keeps an amount the admin typed', () => {
    expect(nextAutoShippingCost({ previousExpected: 50, expected: 0, current: 30, isNewOrder: false })).toBeNull()
    expect(nextAutoShippingCost({ previousExpected: 0, expected: 50, current: '25', isNewOrder: true })).toBeNull()
  })

  it('does nothing when nothing changed or the field is already right', () => {
    expect(nextAutoShippingCost({ previousExpected: 50, expected: 50, current: 0, isNewOrder: false })).toBeNull()
    expect(nextAutoShippingCost({ previousExpected: 0, expected: 50, current: 50, isNewOrder: true })).toBeNull()
    expect(nextAutoShippingCost({ previousExpected: null, expected: 0, current: 0, isNewOrder: true })).toBeNull()
  })
})
