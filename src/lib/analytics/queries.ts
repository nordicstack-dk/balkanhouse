import { routing } from '@/i18n/routing'
import { ORDER_STATUS } from '@/lib/contracts'
import { getPayloadClient } from '@/lib/payload'

import { ANALYTICS_EVENT, PAGE_TYPE, SESSION_GAP_MINUTES } from './contracts'
import { getRetentionStatus, type RetentionStatus } from './purge'

/**
 * Every number the statistics dashboard shows.
 *
 * These run as raw SQL rather than through Payload's find API for two reasons:
 * aggregation over an event table is what SQL is for, and the session logic
 * below genuinely needs window functions. The pool is reached the same way
 * lib/search-db.ts reaches it.
 *
 * ── The one thing to understand before reading any number here ──────────────
 *
 * A visitor hash is salted with a salt that rotates daily, so the same person
 * gets a different hash tomorrow. That means:
 *
 *   • "Visitors" over a multi-day range counts *daily* uniques. Someone who
 *     visits on three days counts three times. This is the price of not
 *     tracking people across days, and the dashboard labels it plainly rather
 *     than quietly reporting an inflated reach figure.
 *
 *   • "Returning" can only mean "came back later the same day". Genuine
 *     longer-horizon loyalty is answered from orders instead (repeatCustomers
 *     below), which is real first-party data rather than an inference.
 *
 * Sessions are reconstructed at query time by splitting each visitor's events
 * on a 30-minute inactivity gap — the industry-standard definition — because
 * storing a session id would be exactly the persistent identifier this whole
 * design avoids.
 */

type Pool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
}

async function getPool(): Promise<Pool> {
  const payload = await getPayloadClient()
  const pool = (payload.db as unknown as { pool?: Pool }).pool
  if (!pool?.query) throw new Error('Postgres pool unavailable')
  return pool
}

const num = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export type DateRange = { from: Date; to: Date }

/** Resolves a day count into an explicit [from, to) window ending now. */
export function rangeForDays(days: number): DateRange {
  const to = new Date()
  const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000)
  return { from, to }
}

/**
 * Shared CTE: the range's events, each tagged with the session it belongs to.
 *
 * `session_seq` is a running count of gap-starts within a visitor, so
 * (visitor_hash, session_seq) uniquely identifies a session. Every query that
 * needs sessions builds on this rather than re-deriving it.
 */
const SESSIONIZED_CTE = `
  WITH ev AS (
    SELECT visitor_hash,
           occurred_at,
           type::text        AS type,
           page_type::text   AS page_type,
           device_type::text AS device_type,
           path,
           locale,
           product_id,
           referrer_host,
           country,
           duration_ms
      FROM analytics_events
     WHERE occurred_at >= $1 AND occurred_at < $2
  ),
  lagged AS (
    SELECT ev.*,
           LAG(occurred_at) OVER (PARTITION BY visitor_hash ORDER BY occurred_at) AS prev_at
      FROM ev
  ),
  sessionized AS (
    SELECT lagged.*,
           SUM(
             CASE
               WHEN prev_at IS NULL
                 OR occurred_at - prev_at > INTERVAL '${SESSION_GAP_MINUTES} minutes'
               THEN 1 ELSE 0
             END
           ) OVER (PARTITION BY visitor_hash ORDER BY occurred_at ROWS UNBOUNDED PRECEDING)
             AS session_seq
      FROM lagged
  )
`

export type TrafficSummary = {
  visitors: number
  pageviews: number
  sessions: number
  /** Share of sessions that saw exactly one page, 0–1. */
  bounceRate: number
  /** Mean visible seconds per session, across sessions with any measured time. */
  avgSessionSeconds: number
  /** Mean visible seconds per page view. */
  avgPageSeconds: number
  /** Daily-unique visitors who opened a second session the same day. */
  returnedSameDay: number
}

export async function getTrafficSummary(range: DateRange): Promise<TrafficSummary> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `${SESSIONIZED_CTE},
     per_session AS (
       SELECT visitor_hash,
              session_seq,
              COUNT(*) FILTER (WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}') AS pageviews,
              COALESCE(SUM(duration_ms), 0) AS visible_ms
         FROM sessionized
        GROUP BY visitor_hash, session_seq
     ),
     per_visitor AS (
       SELECT visitor_hash, COUNT(*) AS sessions
         FROM per_session
        GROUP BY visitor_hash
     )
     SELECT
       (SELECT COUNT(DISTINCT visitor_hash) FROM ev)::int                            AS visitors,
       (SELECT COUNT(*) FROM ev WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}')::int     AS pageviews,
       (SELECT COUNT(*) FROM per_session)::int                                       AS sessions,
       (SELECT COUNT(*) FROM per_session WHERE pageviews <= 1)::int                  AS bounced,
       -- Averaged over sessions that actually reported time: a session whose
       -- exit beacon never fired would otherwise count as zero seconds and drag
       -- the mean toward nonsense.
       (SELECT COALESCE(AVG(visible_ms), 0) FROM per_session WHERE visible_ms > 0)   AS avg_session_ms,
       (SELECT COALESCE(AVG(duration_ms), 0) FROM ev
         WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}' AND duration_ms IS NOT NULL)     AS avg_page_ms,
       (SELECT COUNT(*) FROM per_visitor WHERE sessions > 1)::int                    AS returned_same_day
    `,
    [range.from.toISOString(), range.to.toISOString()],
  )

  const row = rows[0] ?? {}
  const sessions = num(row.sessions)

  return {
    visitors: num(row.visitors),
    pageviews: num(row.pageviews),
    sessions,
    bounceRate: sessions > 0 ? num(row.bounced) / sessions : 0,
    avgSessionSeconds: num(row.avg_session_ms) / 1000,
    avgPageSeconds: num(row.avg_page_ms) / 1000,
    returnedSameDay: num(row.returned_same_day),
  }
}

export type DailyPoint = { day: string; visitors: number; pageviews: number; sessions: number }

/**
 * One row per day in the range, including days with no traffic.
 *
 * The zero-filling matters: a sparkline that silently skips empty days
 * compresses a quiet week into a misleadingly busy-looking line.
 */
export async function getDailySeries(range: DateRange): Promise<DailyPoint[]> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `${SESSIONIZED_CTE},
     per_session AS (
       SELECT visitor_hash, session_seq, MIN(occurred_at) AS started_at
         FROM sessionized
        GROUP BY visitor_hash, session_seq
     ),
     days AS (
       SELECT generate_series(
                date_trunc('day', $1::timestamptz),
                date_trunc('day', $2::timestamptz),
                INTERVAL '1 day'
              ) AS day
     )
     SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            COALESCE(v.visitors, 0)::int  AS visitors,
            COALESCE(v.pageviews, 0)::int AS pageviews,
            COALESCE(s.sessions, 0)::int  AS sessions
       FROM days d
       LEFT JOIN (
         SELECT date_trunc('day', occurred_at) AS day,
                COUNT(DISTINCT visitor_hash) AS visitors,
                COUNT(*) FILTER (WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}') AS pageviews
           FROM ev
          GROUP BY 1
       ) v ON v.day = d.day
       LEFT JOIN (
         SELECT date_trunc('day', started_at) AS day, COUNT(*) AS sessions
           FROM per_session
          GROUP BY 1
       ) s ON s.day = d.day
      ORDER BY d.day`,
    [range.from.toISOString(), range.to.toISOString()],
  )

  return rows.map((row) => ({
    day: String(row.day),
    visitors: num(row.visitors),
    pageviews: num(row.pageviews),
    sessions: num(row.sessions),
  }))
}

export type PageStat = {
  path: string
  pageType: string
  pageviews: number
  visitors: number
  avgSeconds: number
}

/** Hot pages, ranked by views. */
export async function getTopPages(range: DateRange, limit = 12): Promise<PageStat[]> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `SELECT path,
            MIN(page_type::text) AS page_type,
            COUNT(*)::int AS pageviews,
            COUNT(DISTINCT visitor_hash)::int AS visitors,
            COALESCE(AVG(duration_ms) FILTER (WHERE duration_ms IS NOT NULL), 0) AS avg_ms
       FROM analytics_events
      WHERE occurred_at >= $1 AND occurred_at < $2
        AND type = '${ANALYTICS_EVENT.PAGEVIEW}'
      GROUP BY path
      ORDER BY pageviews DESC, visitors DESC
      LIMIT $3`,
    [range.from.toISOString(), range.to.toISOString(), limit],
  )

  return rows.map((row) => ({
    path: String(row.path),
    pageType: String(row.page_type ?? ''),
    pageviews: num(row.pageviews),
    visitors: num(row.visitors),
    avgSeconds: num(row.avg_ms) / 1000,
  }))
}

export type ProductStat = {
  productId: number
  sku: string
  title: string
  views: number
  visitors: number
  addToCarts: number
  /** Add-to-carts per product view, 0–1. */
  cartRate: number
}

/**
 * Hot products: catalogue interest, not sales.
 *
 * Ranked by views but reported alongside the add-to-cart rate, because those
 * answer different questions — a product with many views and a poor cart rate
 * is a pricing or photography problem, which a pure sales ranking hides.
 *
 * Titles are resolved with the same locale fallback Payload applies, mirroring
 * lib/search-db.ts, so an untranslated product still shows a name.
 */
export async function getTopProducts(
  range: DateRange,
  locale: string,
  limit = 12,
): Promise<ProductStat[]> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `WITH stats AS (
       SELECT product_id,
              COUNT(*) FILTER (
                WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}'
                  AND page_type = '${PAGE_TYPE.PRODUCT}'
              )::int AS views,
              COUNT(DISTINCT visitor_hash) FILTER (
                WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}'
                  AND page_type = '${PAGE_TYPE.PRODUCT}'
              )::int AS visitors,
              COUNT(*) FILTER (WHERE type = '${ANALYTICS_EVENT.ADD_TO_CART}')::int AS add_to_carts
         FROM analytics_events
        WHERE occurred_at >= $1 AND occurred_at < $2
          AND product_id IS NOT NULL
        GROUP BY product_id
     )
     SELECT s.product_id,
            p.sku,
            COALESCE(req.title, def.title, p.sku) AS title,
            s.views,
            s.visitors,
            s.add_to_carts
       FROM stats s
       JOIN products p ON p.id = s.product_id
       LEFT JOIN products_locales req ON req._parent_id = p.id AND req._locale = $3
       LEFT JOIN products_locales def ON def._parent_id = p.id AND def._locale = $4
      ORDER BY s.views DESC, s.add_to_carts DESC
      LIMIT $5`,
    [
      range.from.toISOString(),
      range.to.toISOString(),
      locale,
      routing.defaultLocale,
      limit,
    ],
  )

  return rows.map((row) => {
    const views = num(row.views)
    const addToCarts = num(row.add_to_carts)
    return {
      productId: num(row.product_id),
      sku: String(row.sku ?? ''),
      title: String(row.title ?? ''),
      views,
      visitors: num(row.visitors),
      addToCarts,
      cartRate: views > 0 ? addToCarts / views : 0,
    }
  })
}

export type BreakdownRow = { label: string; visitors: number; pageviews: number }

/**
 * Generic single-column breakdown (traffic source, country, device, language).
 *
 * The column name is interpolated, never taken from user input — callers pass
 * one of the four literals below.
 */
async function getBreakdown(
  range: DateRange,
  column: 'referrer_host' | 'country' | 'device_type' | 'locale',
  fallbackLabel: string,
  limit: number,
): Promise<BreakdownRow[]> {
  const pool = await getPool()
  const expr = column === 'device_type' ? 'device_type::text' : column

  const { rows } = await pool.query(
    `SELECT COALESCE(NULLIF(${expr}, ''), $3) AS label,
            COUNT(DISTINCT visitor_hash)::int AS visitors,
            COUNT(*) FILTER (WHERE type = '${ANALYTICS_EVENT.PAGEVIEW}')::int AS pageviews
       FROM analytics_events
      WHERE occurred_at >= $1 AND occurred_at < $2
      GROUP BY 1
      ORDER BY visitors DESC
      LIMIT $4`,
    [range.from.toISOString(), range.to.toISOString(), fallbackLabel, limit],
  )

  return rows.map((row) => ({
    label: String(row.label ?? fallbackLabel),
    visitors: num(row.visitors),
    pageviews: num(row.pageviews),
  }))
}

/** Where traffic comes from. A null referrer means a direct visit. */
export function getTrafficSources(range: DateRange, limit = 10): Promise<BreakdownRow[]> {
  return getBreakdown(range, 'referrer_host', 'Direct / none', limit)
}

export function getCountries(range: DateRange, limit = 10): Promise<BreakdownRow[]> {
  return getBreakdown(range, 'country', 'Unknown', limit)
}

export function getDevices(range: DateRange, limit = 5): Promise<BreakdownRow[]> {
  return getBreakdown(range, 'device_type', 'Unknown', limit)
}

export function getLanguages(range: DateRange, limit = 5): Promise<BreakdownRow[]> {
  return getBreakdown(range, 'locale', 'Unknown', limit)
}

export type FunnelStep = { key: string; label: string; sessions: number }

/**
 * Where shoppers drop out, counted in sessions.
 *
 * Sessions rather than events, because a session is the closest cookieless
 * stand-in for "one shopping attempt" — counting events would let one indecisive
 * visitor who added six items look like six shoppers.
 *
 * The steps are deliberately *not* required to be sequential: a session counts
 * at "added to cart" whether or not it also viewed a product page, since a grid
 * card can be added from a category listing. Each step therefore reads as "how
 * many attempts got at least this far".
 */
export async function getFunnel(range: DateRange): Promise<FunnelStep[]> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `${SESSIONIZED_CTE},
     per_session AS (
       SELECT visitor_hash,
              session_seq,
              BOOL_OR(page_type = '${PAGE_TYPE.PRODUCT}'
                      AND type = '${ANALYTICS_EVENT.PAGEVIEW}')      AS saw_product,
              BOOL_OR(type = '${ANALYTICS_EVENT.ADD_TO_CART}')       AS added,
              BOOL_OR(page_type IN ('${PAGE_TYPE.CHECKOUT}', '${PAGE_TYPE.CART}')
                      AND type = '${ANALYTICS_EVENT.PAGEVIEW}')      AS reached_checkout,
              BOOL_OR(type = '${ANALYTICS_EVENT.ORDER_PLACED}')      AS ordered
         FROM sessionized
        GROUP BY visitor_hash, session_seq
     )
     SELECT COUNT(*)::int                                      AS visited,
            COUNT(*) FILTER (WHERE saw_product)::int           AS viewed_product,
            COUNT(*) FILTER (WHERE added)::int                 AS added_to_cart,
            COUNT(*) FILTER (WHERE reached_checkout)::int      AS reached_checkout,
            COUNT(*) FILTER (WHERE ordered)::int               AS ordered
       FROM per_session`,
    [range.from.toISOString(), range.to.toISOString()],
  )

  const row = rows[0] ?? {}
  return [
    { key: 'visited', label: 'Visited the shop', sessions: num(row.visited) },
    { key: 'viewed_product', label: 'Viewed a product', sessions: num(row.viewed_product) },
    { key: 'added_to_cart', label: 'Added to cart', sessions: num(row.added_to_cart) },
    { key: 'reached_checkout', label: 'Reached cart / checkout', sessions: num(row.reached_checkout) },
    { key: 'ordered', label: 'Placed an order', sessions: num(row.ordered) },
  ]
}

export type RepeatCustomers = {
  ordersInRange: number
  repeatOrders: number
  /** Share of the range's orders placed by someone who had ordered before. */
  repeatRate: number
  distinctCustomers: number
}

/**
 * Real retention, from orders rather than from tracking.
 *
 * Because visitor hashes cannot span days by design, this is the honest answer
 * to "do people come back". It is first-party contract data — no inference, no
 * tracking, and it survives the analytics retention window because orders are
 * kept for their own (accounting) reasons.
 *
 * An order counts as a repeat when the same email ordered at least once before
 * it, at any point in history — not just within the selected range.
 */
export async function getRepeatCustomers(range: DateRange): Promise<RepeatCustomers> {
  const pool = await getPool()

  const { rows } = await pool.query(
    `WITH o AS (
       SELECT lower(trim(customer_email)) AS email, created_at
         FROM orders
        WHERE customer_email IS NOT NULL
          AND trim(customer_email) <> ''
          AND status::text <> '${ORDER_STATUS.CANCELLED}'
     ),
     ranked AS (
       SELECT email,
              created_at,
              ROW_NUMBER() OVER (PARTITION BY email ORDER BY created_at) AS seq
         FROM o
     )
     SELECT COUNT(*)::int                          AS orders_in_range,
            COUNT(*) FILTER (WHERE seq > 1)::int   AS repeat_orders,
            COUNT(DISTINCT email)::int             AS distinct_customers
       FROM ranked
      WHERE created_at >= $1 AND created_at < $2`,
    [range.from.toISOString(), range.to.toISOString()],
  )

  const row = rows[0] ?? {}
  const ordersInRange = num(row.orders_in_range)

  return {
    ordersInRange,
    repeatOrders: num(row.repeat_orders),
    repeatRate: ordersInRange > 0 ? num(row.repeat_orders) / ordersInRange : 0,
    distinctCustomers: num(row.distinct_customers),
  }
}

export type DashboardData = {
  range: DateRange
  days: number
  retention: RetentionStatus
  summary: TrafficSummary
  series: DailyPoint[]
  topPages: PageStat[]
  topProducts: ProductStat[]
  sources: BreakdownRow[]
  countries: BreakdownRow[]
  devices: BreakdownRow[]
  languages: BreakdownRow[]
  funnel: FunnelStep[]
  repeat: RepeatCustomers
  /** True when nothing has been collected yet, so the view can explain itself. */
  empty: boolean
}

/**
 * Everything the dashboard renders, fetched concurrently.
 *
 * The queries are independent, so they go out together rather than serially —
 * on a pooled Neon connection the difference between one round trip and ten is
 * what keeps the admin page snappy.
 */
export async function getDashboardData(days: number, locale: string): Promise<DashboardData> {
  const range = rangeForDays(days)

  const [
    summary,
    series,
    topPages,
    topProducts,
    sources,
    countries,
    devices,
    languages,
    funnel,
    repeat,
    retention,
  ] = await Promise.all([
    getTrafficSummary(range),
    getDailySeries(range),
    getTopPages(range),
    getTopProducts(range, locale),
    getTrafficSources(range),
    getCountries(range),
    getDevices(range),
    getLanguages(range),
    getFunnel(range),
    getRepeatCustomers(range),
    getRetentionStatus(),
  ])

  return {
    range,
    days,
    retention,
    summary,
    series,
    topPages,
    topProducts,
    sources,
    countries,
    devices,
    languages,
    funnel,
    repeat,
    empty: summary.pageviews === 0 && repeat.ordersInRange === 0,
  }
}
