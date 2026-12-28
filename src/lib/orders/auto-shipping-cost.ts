import { toFiniteNumber } from '@/lib/orders/line-item-row-path'

export type AutoShippingCostInput = {
  /**
   * The delivery cost Site Settings implied the last time this was asked, or
   * null the first time it is known (the settings have just loaded).
   */
  previousExpected: number | null
  /** The delivery cost Site Settings imply for the order as it is now. */
  expected: number
  /** What the Shipping cost field holds. */
  current: unknown
  /** True for an order that has not been saved yet. */
  isNewOrder: boolean
}

/**
 * Decides whether the admin order form should rewrite the Shipping cost field,
 * and to what. Returns null to leave the field as it is.
 *
 * The field follows Site Settings only while it still holds the amount the
 * settings implied before the change: an amount the admin typed is kept, and a
 * saved order is not touched just because it was opened.
 */
export function nextAutoShippingCost({
  previousExpected,
  expected,
  current,
  isNewOrder,
}: AutoShippingCostInput): number | null {
  const currentCost = toFiniteNumber(current) ?? 0
  if (currentCost === expected) {
    return null
  }

  if (previousExpected == null) {
    // First look: only a new order that still has no shipping cost is filled.
    return isNewOrder && currentCost === 0 ? expected : null
  }

  if (previousExpected === expected) {
    return null
  }

  return currentCost === previousExpected ? expected : null
}
