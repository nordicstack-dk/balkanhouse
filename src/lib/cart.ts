import type { Unit } from '@/lib/contracts'
import { computeLineTotalDkk } from '@/lib/orders/order-totals'
import { applyPromo, fromOre, toOre } from '@/lib/pricing'

export type CartItem = {
  productId: number
  sku: string
  title: string
  quantity: number
  priceDkk: number
  /** Carts saved before a unit was added may hold a value no longer in the enum. */
  unit: Unit
  promoPercent: number | null
  /** Snapshot of the product's primary image at add-to-cart time; optional for carts saved before this field existed. */
  imageUrl?: string | null
}

export const CART_STORAGE_KEY = 'balkanhouse-cart'

/** Most units of one product per order; the server enforces the same cap (audit item 12). */
export const MAX_CART_QUANTITY = 99

export function clampCartQuantity(quantity: number): number {
  if (!Number.isFinite(quantity)) return 1
  return Math.min(MAX_CART_QUANTITY, Math.max(1, Math.floor(quantity)))
}

export function cartSubtotal(items: CartItem[]): number {
  // Single source of truth for promo pricing so the cart total can never drift
  // from the checkout summary and the created order (audit F27).
  // Same integer-øre math as the server's order totals (audit item 10).
  return fromOre(
    items.reduce((sum, item) => {
      const unit = applyPromo(item.priceDkk, item.promoPercent)
      return sum + toOre(computeLineTotalDkk(unit, item.quantity))
    }, 0),
  )
}

/** A line's total at the promotion price (what the customer pays). */
export function cartLineTotal(item: CartItem): number {
  return computeLineTotalDkk(applyPromo(item.priceDkk, item.promoPercent), item.quantity)
}

/** A line's total before any promotion, shown struck through next to the paid total. */
export function cartLineOriginalTotal(item: CartItem): number {
  return computeLineTotalDkk(item.priceDkk, item.quantity)
}

export function hasPromo(item: CartItem): boolean {
  return item.promoPercent != null && item.promoPercent > 0
}

/** What the promotions save across the cart; 0 when nothing is discounted. */
export function cartSavings(items: CartItem[]): number {
  return fromOre(
    items.reduce((sum, item) => sum + toOre(cartLineOriginalTotal(item)) - toOre(cartLineTotal(item)), 0),
  )
}

export function cartItemCount(items: CartItem[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0)
}
