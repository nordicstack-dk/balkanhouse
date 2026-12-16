/**
 * Shared vocabulary for the first-party analytics pipeline.
 *
 * The design constraint that shapes everything here: the storefront measures
 * traffic **without cookies, without localStorage and without any persistent
 * identifier**. Nothing is written to the visitor's device, so the analytics
 * never engages Article 5(3) of the ePrivacy Directive and needs no consent
 * banner — see docs/analytics-privacy.md for the full reasoning.
 *
 * That choice has consequences the rest of the code has to respect:
 *  - a visitor is identified only by a salted hash whose salt rotates daily
 *    (see visitor-hash.ts), so nobody can be followed from one day to the next;
 *  - sessions are therefore reconstructed at query time from event gaps rather
 *    than carried in a cookie;
 *  - "unique visitors" over a multi-day range means *daily* uniques summed.
 *    The dashboard says so out loud rather than quietly overstating reach.
 */

/** Event kinds written to `analytics-events`. Kept deliberately small. */
export const ANALYTICS_EVENT = {
  /** A page was rendered to a visitor. */
  PAGEVIEW: 'pageview',
  /** A product was added to the cart, from anywhere in the storefront. */
  ADD_TO_CART: 'add_to_cart',
  /** An order was created — the end of the funnel. Server-side only (INPUT-6). */
  ORDER_PLACED: 'order_placed',
} as const

export type AnalyticsEvent = (typeof ANALYTICS_EVENT)[keyof typeof ANALYTICS_EVENT]

export const ANALYTICS_EVENT_OPTIONS: { label: string; value: AnalyticsEvent }[] = [
  { label: 'Page view', value: ANALYTICS_EVENT.PAGEVIEW },
  { label: 'Add to cart', value: ANALYTICS_EVENT.ADD_TO_CART },
  { label: 'Order placed', value: ANALYTICS_EVENT.ORDER_PLACED },
]

/**
 * Coarse classification of a URL, derived server-side from the path. Grouping
 * by type lets the funnel and the dashboard talk about "product pages" without
 * pattern-matching paths in every query.
 */
export const PAGE_TYPE = {
  HOME: 'home',
  SHOP: 'shop',
  CATEGORY: 'category',
  PRODUCT: 'product',
  OFFERS: 'offers',
  CART: 'cart',
  CHECKOUT: 'checkout',
  CONFIRMATION: 'confirmation',
  CONTENT: 'content',
  OTHER: 'other',
} as const

export type PageType = (typeof PAGE_TYPE)[keyof typeof PAGE_TYPE]

export const PAGE_TYPE_OPTIONS: { label: string; value: PageType }[] = [
  { label: 'Home', value: PAGE_TYPE.HOME },
  { label: 'Shop', value: PAGE_TYPE.SHOP },
  { label: 'Category', value: PAGE_TYPE.CATEGORY },
  { label: 'Product', value: PAGE_TYPE.PRODUCT },
  { label: 'Offers', value: PAGE_TYPE.OFFERS },
  { label: 'Cart', value: PAGE_TYPE.CART },
  { label: 'Checkout', value: PAGE_TYPE.CHECKOUT },
  { label: 'Confirmation', value: PAGE_TYPE.CONFIRMATION },
  { label: 'Content page', value: PAGE_TYPE.CONTENT },
  { label: 'Other', value: PAGE_TYPE.OTHER },
]

/**
 * Device class, derived from the User-Agent string. Only these three buckets
 * are stored — never the raw UA — because the raw string is a strong
 * fingerprinting vector and the shop only ever needs "does this render on a
 * phone" granularity.
 */
export const DEVICE_TYPE = {
  MOBILE: 'mobile',
  TABLET: 'tablet',
  DESKTOP: 'desktop',
} as const

export type DeviceType = (typeof DEVICE_TYPE)[keyof typeof DEVICE_TYPE]

export const DEVICE_TYPE_OPTIONS: { label: string; value: DeviceType }[] = [
  { label: 'Mobile', value: DEVICE_TYPE.MOBILE },
  { label: 'Tablet', value: DEVICE_TYPE.TABLET },
  { label: 'Desktop', value: DEVICE_TYPE.DESKTOP },
]

/** The collect endpoint the browser beacons to. */
export const ANALYTICS_COLLECT_PATH = '/api/analytics/collect'

/**
 * Inactivity gap that ends a session, matching the de-facto web-analytics
 * standard. Sessions are derived from this at query time (analytics/queries.ts)
 * rather than stored, because a stored session id would be exactly the kind of
 * persistent identifier this design avoids.
 */
export const SESSION_GAP_MINUTES = 30

/**
 * How long a single page view may count toward "time on page". A tab left open
 * overnight would otherwise swamp every average; the tracker only counts
 * *visible* time, and this caps the rest.
 */
export const MAX_PAGE_DURATION_MS = 30 * 60 * 1000

/**
 * Storage limitation (GDPR Art. 5(1)(e)): raw event rows are deleted after this
 * many days by the purge (see analytics/purge.ts). Override with ANALYTICS_RETENTION_DAYS.
 *
 * The dashboard never offers a range longer than this, so the UI can't show a
 * window that the retention policy has already emptied.
 */
export const DEFAULT_RETENTION_DAYS = 90

export function retentionDays(): number {
  const raw = Number(process.env.ANALYTICS_RETENTION_DAYS)
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_RETENTION_DAYS
  // Cap at a year regardless of configuration — beyond that the "short
  // retention" justification in the privacy notice stops being true.
  return Math.min(Math.floor(raw), 365)
}

/** Selectable dashboard ranges, in days. Clamped to the retention window. */
export const RANGE_OPTIONS = [7, 30, 90] as const
export type RangeDays = (typeof RANGE_OPTIONS)[number]

export function isRangeDays(value: unknown): value is RangeDays {
  return RANGE_OPTIONS.includes(Number(value) as RangeDays)
}
