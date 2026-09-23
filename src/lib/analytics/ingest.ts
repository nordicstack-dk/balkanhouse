import { createLogger } from '@/lib/log'
import { getPayloadClient } from '@/lib/payload'

import {
  ANALYTICS_EVENT,
  MAX_PAGE_DURATION_MS,
  PAGE_TYPE,
  type AnalyticsEvent,
} from './contracts'
import {
  classifyPath,
  clientIp,
  country,
  deviceTypeFromUserAgent,
  hasOptedOut,
  isBot,
  normalizePath,
  productSlugFromPath,
  referrerHost,
} from './request'
import { computeVisitorHash } from './visitor-hash'

const log = createLogger('analytics')

/**
 * Server side of the collect endpoint: validate, minimise, store.
 *
 * Every rejection path here returns quietly rather than erroring. A tracking
 * beacon must never be able to break a page, surface an error to a shopper, or
 * tell a caller anything about what was stored — so the endpoint answers 204 to
 * everything and the detail stays in the logs.
 */

/** What the browser is allowed to send. Anything else is rejected outright. */
export type CollectBody = {
  /** 'duration' is a wire-only kind: it updates a pageview row, never inserts. */
  type: AnalyticsEvent | 'duration'
  path?: string
  referrer?: string | null
  viewId?: string | null
  /** Product SKU, sent with add-to-cart; product views resolve it from the path. */
  productSku?: string | null
  durationMs?: number | null
}

export type IngestResult =
  | { stored: true }
  | { stored: false; reason: 'opted_out' | 'bot' | 'invalid' | 'rate_limited' | 'error' }

const VALID_TYPES: ReadonlySet<string> = new Set([
  ANALYTICS_EVENT.PAGEVIEW,
  ANALYTICS_EVENT.ADD_TO_CART,
  ANALYTICS_EVENT.ORDER_PLACED,
  'duration',
])

/**
 * Best-effort flood control, per warm instance.
 *
 * This is not a security boundary — serverless spreads requests across
 * instances, so a determined flooder routes around it. It exists to stop one
 * looping tab or a buggy deploy from writing thousands of rows a minute and
 * skewing the dashboard. Real abuse protection belongs at the edge.
 */
const RATE_WINDOW_MS = 60_000
const RATE_MAX_EVENTS = 120
const seen = new Map<string, { count: number; resetAt: number }>()

function rateLimited(visitorHash: string, now: number): boolean {
  const entry = seen.get(visitorHash)
  if (!entry || now > entry.resetAt) {
    seen.set(visitorHash, { count: 1, resetAt: now + RATE_WINDOW_MS })
    // Opportunistic sweep so the map cannot grow without bound on a long-lived
    // instance; cheap because it only runs when a new window opens.
    if (seen.size > 5000) {
      for (const [key, value] of seen) if (now > value.resetAt) seen.delete(key)
    }
    return false
  }
  entry.count += 1
  return entry.count > RATE_MAX_EVENTS
}

/** Parses and bounds the duration an exit beacon reports. */
function sanitizeDuration(value: unknown): number | null {
  const ms = Number(value)
  if (!Number.isFinite(ms) || ms < 0) return null
  return Math.min(Math.round(ms), MAX_PAGE_DURATION_MS)
}

/**
 * SKU → product id, memoised per instance.
 *
 * Product pages are the busiest route on the shop, and each view would
 * otherwise cost a lookup just to attach a foreign key. SKUs are stable, so a
 * long TTL is safe; a miss simply stores the view without a product link.
 */
const SKU_TTL_MS = 10 * 60 * 1000
const skuCache = new Map<string, { id: number | null; expiresAt: number }>()

async function resolveProductId(sku: string | null): Promise<number | null> {
  if (!sku) return null

  const now = Date.now()
  const cached = skuCache.get(sku)
  if (cached && cached.expiresAt > now) return cached.id

  try {
    const payload = await getPayloadClient()
    const result = await payload.find({
      collection: 'products',
      where: { sku: { equals: sku } },
      limit: 1,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    const id = result.docs[0]?.id ?? null
    skuCache.set(sku, { id: typeof id === 'number' ? id : null, expiresAt: now + SKU_TTL_MS })
    return typeof id === 'number' ? id : null
  } catch (err) {
    log.warn('product lookup failed; storing event without product link', { err })
    return null
  }
}

type Pool = { query: (text: string, params?: unknown[]) => Promise<{ rowCount?: number | null }> }

/**
 * Attaches a visible-time measurement to the pageview row the beacon names.
 *
 * Scoped to the sender's own visitor hash and to rows that have no duration
 * yet, so a replayed or forged beacon cannot rewrite someone else's timing or
 * inflate a page's average by firing repeatedly.
 */
async function applyDuration(
  viewId: string,
  visitorHash: string,
  durationMs: number,
): Promise<boolean> {
  const payload = await getPayloadClient()
  const pool = (payload.db as unknown as { pool?: Pool }).pool
  if (!pool?.query) return false

  const result = await pool.query(
    `UPDATE analytics_events
        SET duration_ms = $1
      WHERE view_id = $2
        AND visitor_hash = $3
        AND duration_ms IS NULL`,
    [durationMs, viewId, visitorHash],
  )
  return (result.rowCount ?? 0) > 0
}

/**
 * The one entry point the collect route calls.
 *
 * `siteHost` comes from the request, and is mixed into the visitor hash and
 * used to recognise same-site referrers.
 */
export async function ingest(
  body: unknown,
  headers: Headers,
  siteHost: string,
): Promise<IngestResult> {
  // Honour an explicit opt-out before doing any work at all — including before
  // computing a hash, so an objecting visitor is never pseudonymised either.
  if (hasOptedOut(headers)) return { stored: false, reason: 'opted_out' }

  const userAgent = headers.get('user-agent') ?? ''
  if (isBot(userAgent)) return { stored: false, reason: 'bot' }

  if (!body || typeof body !== 'object') return { stored: false, reason: 'invalid' }
  const input = body as CollectBody

  if (typeof input.type !== 'string' || !VALID_TYPES.has(input.type)) {
    return { stored: false, reason: 'invalid' }
  }

  let visitorHash: string
  try {
    visitorHash = await computeVisitorHash({
      ip: clientIp(headers),
      userAgent,
      site: siteHost,
    })
  } catch (err) {
    log.error('visitor hashing failed', { err })
    return { stored: false, reason: 'error' }
  }

  if (rateLimited(visitorHash, Date.now())) return { stored: false, reason: 'rate_limited' }

  try {
    // The exit beacon updates an existing row rather than inserting one.
    if (input.type === 'duration') {
      const viewId = typeof input.viewId === 'string' ? input.viewId.slice(0, 64) : null
      const durationMs = sanitizeDuration(input.durationMs)
      if (!viewId || durationMs === null) return { stored: false, reason: 'invalid' }
      const applied = await applyDuration(viewId, visitorHash, durationMs)
      return applied ? { stored: true } : { stored: false, reason: 'invalid' }
    }

    if (typeof input.path !== 'string' || !input.path) return { stored: false, reason: 'invalid' }

    const { path, locale } = normalizePath(input.path)
    const pageType = classifyPath(path)

    // A product view takes its SKU from the URL; an add-to-cart carries it,
    // because it can fire from a grid card on any page.
    const sku =
      input.type === ANALYTICS_EVENT.ADD_TO_CART
        ? typeof input.productSku === 'string'
          ? input.productSku.slice(0, 255)
          : null
        : pageType === PAGE_TYPE.PRODUCT
          ? productSlugFromPath(path)
          : null

    const productId = await resolveProductId(sku)

    const payload = await getPayloadClient()
    await payload.create({
      collection: 'analytics-events',
      overrideAccess: true,
      depth: 0,
      data: {
        type: input.type,
        occurredAt: new Date().toISOString(),
        visitorHash,
        viewId:
          input.type === ANALYTICS_EVENT.PAGEVIEW && typeof input.viewId === 'string'
            ? input.viewId.slice(0, 64)
            : null,
        path,
        pageType,
        locale,
        product: productId,
        referrerHost: referrerHost(input.referrer, siteHost),
        country: country(headers),
        deviceType: deviceTypeFromUserAgent(userAgent),
      },
    })

    return { stored: true }
  } catch (err) {
    // Never propagate: a failed write must not turn into a visible error on the
    // storefront. Losing a data point is always preferable.
    log.error('event ingest failed', { type: input.type, err })
    return { stored: false, reason: 'error' }
  }
}
