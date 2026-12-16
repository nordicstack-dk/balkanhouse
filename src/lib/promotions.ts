import { isPublishedStock } from '@/lib/contracts'
import type { Product, Promotion } from '@/payload-types'

/**
 * Shop segment for the discounts listing. It is a static route, so it shadows
 * `/shop/[categorySlug]` — a CMS category given this slug would be unreachable.
 * Not localised: the project's paths are fixed segments across locales
 * (`/shop`, `/produs`, `/cos`).
 */
export const OFFERS_SLUG = 'oferte'

/** The shop's calendar. Promotion dates are whole days in this zone. */
export const SHOP_TIME_ZONE = 'Europe/Copenhagen'

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHOP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Calendar day (YYYY-MM-DD) of an instant, in Copenhagen. */
export function shopDay(value: string | Date): string | null {
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return null
  return dayFormatter.format(date)
}

/**
 * Whether a promotion is live at `now` (audit item 8).
 *
 * Payload's `dayOnly` date picker stores the chosen day at 12:00, so comparing
 * raw timestamps made a promotion start at noon on its first day and end at
 * noon on its last. Dates are compared as Copenhagen calendar days instead:
 * live from the start of the first day through the end of the last day, as the
 * admin text says. This also fixes rows saved before the change.
 */
export function isPromotionActive(
  promotion: Pick<Promotion, 'startDate' | 'endDate'>,
  now: Date = new Date(),
): boolean {
  const today = shopDay(now)
  const first = promotion.startDate ? shopDay(promotion.startDate) : null
  const last = promotion.endDate ? shopDay(promotion.endDate) : null
  if (!today || !first || !last) return false
  return first <= today && today <= last
}

/** Highest discount first, then id, so the choice never depends on query order. */
export function sortPromotions(promotions: Promotion[]): Promotion[] {
  return [...promotions].sort(
    (a, b) => (b.percentOff ?? 0) - (a.percentOff ?? 0) || a.id - b.id,
  )
}

/**
 * The discount for a product: the highest `percentOff` among the active
 * promotions that include it (audit item 8: previously the first match in an
 * unsorted list won).
 */
export function getPromoPercentForProduct(
  productId: number,
  promotions: Promotion[],
): number | null {
  let best: number | null = null
  for (const promo of promotions) {
    const products = promo.products
    if (!products?.length) continue

    const ids = products.map((p) => (typeof p === 'number' ? p : p.id))
    if (ids.includes(productId) && (best === null || promo.percentOff > best)) {
      best = promo.percentOff
    }
  }
  return best
}

export function getPromotedProducts(promotions: Promotion[]): Product[] {
  const seen = new Set<number>()
  const products: Product[] = []

  for (const promo of promotions) {
    for (const item of promo.products ?? []) {
      if (typeof item === 'number') continue
      // Products reach here through the promotion's nested relationship, so the
      // PUBLISHED where-filter never applied. Without this check, linking a
      // hidden product to a promotion would put it back on the home carousel
      // and /shop/oferte.
      if (!isPublishedStock(item.stockStatus)) continue
      if (seen.has(item.id)) continue
      seen.add(item.id)
      products.push(item)
    }
  }

  return products
}
