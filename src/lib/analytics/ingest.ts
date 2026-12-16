import { createHash, randomBytes } from 'node:crypto'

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
  | {
      stored: false
      reason: 'opted_out' | 'bot' | 'invalid' | 'rate_limited' | 'error' | 'disabled'
    }

/**
 * `order_placed` is deliberately absent (security review INPUT-6): anyone can
 * post to this endpoint, so a beacon-borne "sale" proves nothing. It is
 * recorded server-side when an order is actually created (server-events.ts).
 */
const VALID_TYPES: ReadonlySet<string> = new Set([
  ANALYTICS_EVENT.PAGEVIEW,
  ANALYTICS_EVENT.ADD_TO_CART,
  'duration',
])

/**
 * Kill switch: ANALYTICS_INGEST_DISABLED=true drops every event before any
 * database work (no event row, no daily salt, no traffic-triggered purge).
 * Meant for local runs whose .env points at a real database, so browsing the
 * storefront there writes nothing. Applies to the beacon and to server-side
 * events alike.
 */
export function analyticsIngestDisabled(): boolean {
  return process.env.ANALYTICS_INGEST_DISABLED === 'true'
}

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
/** Hard caps so a flood of new keys cannot grow memory without bound (item 13). */
export const MAX_RATE_KEYS = 10_000
export const MAX_SKU_CACHE_ENTRIES = 2_000
const seen = new Map<string, { count: number; resetAt: number }>()

/**
 * The limiter is keyed on the client IP only (audit item 13): keyed on the
 * visitor hash, which mixes in the User-Agent, a flooder got a fresh budget
 * per made-up UA. The IP is hashed with a random per-process secret, so the
 * map never holds a raw address and the key means nothing outside this
 * instance's memory.
 */
const RATE_KEY_SECRET = randomBytes(16)
export function rateLimitKey(ip: string): string {
  return createHash('sha256').update(RATE_KEY_SECRET).update(ip).digest('base64url').slice(0, 22)
}

/** Delete oldest-inserted entries until the map is at most `max` long. */
function evictOldest<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next()
    if (oldest.done) break
    map.delete(oldest.value)
  }
}

export function rateLimited(key: string, now: number): boolean {
  const entry = seen.get(key)
  if (!entry || now > entry.resetAt) {
    seen.delete(key)
    seen.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS })
    // Sweep expired windows when the map gets large, then enforce the cap.
    if (seen.size > MAX_RATE_KEYS / 2) {
      for (const [k, value] of seen) if (now > value.resetAt) seen.delete(k)
    }
    evictOldest(seen, MAX_RATE_KEYS)
    return false
  }
  entry.count += 1
  return entry.count > RATE_MAX_EVENTS
}

/** Test hook. */
export function rateLimiterSizeForTests(): number {
  return seen.size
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
 *
 * Returns the product id, null when no product has that SKU, or undefined when
 * the lookup itself failed (e.g. a transient database error); the caller
 * decides what that means for its event type and logs the outcome.
 */
const SKU_TTL_MS = 10 * 60 * 1000
const skuCache = new Map<string, { id: number | null; expiresAt: number }>()

async function resolveProductId(sku: string | null): Promise<number | null | undefined> {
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
    // The SKU comes from the client (add-to-cart beacons), so bound the cache.
    skuCache.delete(sku)
    skuCache.set(sku, { id: typeof id === 'number' ? id : null, expiresAt: now + SKU_TTL_MS })
    evictOldest(skuCache, MAX_SKU_CACHE_ENTRIES)
    return typeof id === 'number' ? id : null
  } catch (err) {
    log.warn('product lookup failed', { err })
    return undefined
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

  if (rateLimited(rateLimitKey(clientIp(headers)), Date.now())) {
    return { stored: false, reason: 'rate_limited' }
  }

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

    // The cart lives in the browser, so add-to-cart has no server-side signal
    // and stays a beacon event. It must at least name a real product (INPUT-6):
    // a made-up SKU is not stored, so forged rows cannot invent products and
    // every stored one counts against a real catalogue entry. What remains
    // forgeable (real SKUs, many IPs) is bounded by the per-IP limiter above
    // and by an edge rate limit on this route.
    if (input.type === ANALYTICS_EVENT.ADD_TO_CART) {
      if (productId === undefined) {
        // Lookup failed (transient DB error): the SKU cannot be verified, so
        // the event is dropped rather than stored unverified. Analytics only;
        // a blip under-counts add-to-cart slightly (review REV-5).
        log.warn('add_to_cart dropped: product lookup failed, SKU not verified')
        return { stored: false, reason: 'error' }
      }
      if (productId === null) return { stored: false, reason: 'invalid' }
    } else if (productId === undefined) {
      log.warn('storing event without product link: product lookup failed')
    }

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
        product: productId ?? null,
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
