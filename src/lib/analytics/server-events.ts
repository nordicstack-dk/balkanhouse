import { createLogger } from '@/lib/log'
import { getPayloadClient } from '@/lib/payload'

import { ANALYTICS_EVENT } from './contracts'
import { analyticsIngestDisabled, type IngestResult } from './ingest'
import {
  classifyPath,
  clientIp,
  country,
  deviceTypeFromUserAgent,
  hasOptedOut,
  isBot,
  normalizePath,
  siteHostFromHeaders,
} from './request'
import { computeVisitorHash } from './visitor-hash'

const log = createLogger('analytics')

/**
 * Analytics events recorded by the server instead of the browser beacon.
 *
 * `order_placed` lives here (security review INPUT-6): the public collect
 * endpoint cannot tell a real purchase from a forged POST, so the event is
 * written exactly once, by createOrder, after the order row exists.
 *
 * The privacy design is unchanged. The row is the same one the beacon used to
 * write from the confirmation page: the same daily-salted visitor hash (from
 * the same request headers: IP, User-Agent, Host — used as hash input only,
 * never stored), the same coarse attributes, and nothing about the order — no
 * id, no number, no amount. Opt-out signals and bot filtering apply as on the
 * beacon. So the funnel still joins the order to the visit's other events by
 * visitor hash, and nothing new links an order to a visitor in the database.
 */

/**
 * The current request's headers, copied so they can be used after the
 * response (inside after()). Null outside a request scope (scripts, tests).
 */
export async function readRequestHeaders(): Promise<Headers | null> {
  try {
    const { headers } = await import('next/headers')
    return new Headers(await headers())
  } catch {
    return null
  }
}

/**
 * Writes one `order_placed` event for the visitor making this request. Never
 * throws: losing a data point must never affect checkout.
 */
export async function recordOrderPlaced(
  headers: Headers,
  opts: { locale?: string | null } = {},
): Promise<IngestResult> {
  if (analyticsIngestDisabled()) return { stored: false, reason: 'disabled' }
  if (hasOptedOut(headers)) return { stored: false, reason: 'opted_out' }

  const userAgent = headers.get('user-agent') ?? ''
  if (isBot(userAgent)) return { stored: false, reason: 'bot' }

  try {
    const siteHost = siteHostFromHeaders(headers)
    const visitorHash = await computeVisitorHash({
      ip: clientIp(headers),
      userAgent,
      site: siteHost,
    })

    // The page the beacon used to report from, so path/page-type breakdowns
    // read as before.
    const { path, locale } = normalizePath(
      opts.locale ? `/${opts.locale}/checkout/confirmation` : '/checkout/confirmation',
    )

    const payload = await getPayloadClient()
    await payload.create({
      collection: 'analytics-events',
      overrideAccess: true,
      depth: 0,
      data: {
        type: ANALYTICS_EVENT.ORDER_PLACED,
        occurredAt: new Date().toISOString(),
        visitorHash,
        viewId: null,
        path,
        pageType: classifyPath(path),
        locale,
        product: null,
        referrerHost: null,
        country: country(headers),
        deviceType: deviceTypeFromUserAgent(userAgent),
      },
    })
    return { stored: true }
  } catch (err) {
    log.error('order_placed event failed', { err })
    return { stored: false, reason: 'error' }
  }
}
