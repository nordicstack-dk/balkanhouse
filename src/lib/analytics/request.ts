import { routing } from '@/i18n/routing'

import { DEVICE_TYPE, PAGE_TYPE, type DeviceType, type PageType } from './contracts'

/**
 * Turning a raw request into the handful of non-identifying attributes we are
 * willing to store. Everything in this file is data minimisation in practice:
 * each function throws away more than it keeps.
 */

/**
 * Strips the locale prefix and the query string from a storefront path.
 *
 * The query string is dropped rather than stored, and this is deliberate: it is
 * the most likely place for personal data to leak into analytics (an email in a
 * ?order= link, a search term, a session token pasted into a URL). We never want
 * to be in the position of scrubbing it after the fact, so it never lands.
 *
 * The locale prefix is split off so /ro/produs/x and /da/produs/x aggregate as
 * one page, with the language reported separately.
 */
export function normalizePath(rawPath: string): { path: string; locale: string | null } {
  let path = rawPath.trim()

  // Accept a full URL as well as a path; take only the pathname either way.
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname
    } catch {
      return { path: '/', locale: null }
    }
  }

  // Drop query and fragment.
  path = path.split('?')[0].split('#')[0]

  if (!path.startsWith('/')) path = `/${path}`

  // Collapse duplicate slashes and drop a trailing one (but keep the root).
  path = path.replace(/\/{2,}/g, '/')
  if (path.length > 1) path = path.replace(/\/+$/, '')

  const segments = path.split('/').filter(Boolean)
  const maybeLocale = segments[0]
  const locale = (routing.locales as readonly string[]).includes(maybeLocale ?? '')
    ? (maybeLocale as string)
    : null

  const rest = locale ? segments.slice(1) : segments
  const normalized = rest.length ? `/${rest.join('/')}` : '/'

  // Hard cap: a pathological URL should never blow up the row.
  return { path: normalized.slice(0, 255), locale }
}

/**
 * Classifies a normalized (locale-stripped) path into a coarse page type.
 *
 * Mirrors the storefront's route layout under src/app/(frontend)/[locale].
 * A route added there without a case here simply lands in `content`/`other`,
 * which degrades the grouping but never breaks collection.
 */
export function classifyPath(path: string): PageType {
  if (path === '/') return PAGE_TYPE.HOME

  const segments = path.split('/').filter(Boolean)
  const [first, second] = segments

  switch (first) {
    case 'produs':
      return PAGE_TYPE.PRODUCT
    case 'shop':
      if (!second) return PAGE_TYPE.SHOP
      return second === 'oferte' ? PAGE_TYPE.OFFERS : PAGE_TYPE.CATEGORY
    case 'cos':
      return PAGE_TYPE.CART
    case 'checkout':
      return second === 'confirmation' ? PAGE_TYPE.CONFIRMATION : PAGE_TYPE.CHECKOUT
    case 'despre':
    case 'faq':
    case 'contact':
    case 'confidentialitate':
      return PAGE_TYPE.CONTENT
    default:
      return PAGE_TYPE.OTHER
  }
}

/** The product slug in a /produs/<slug> path, if this is a product page. */
export function productSlugFromPath(path: string): string | null {
  const segments = path.split('/').filter(Boolean)
  if (segments[0] !== 'produs' || !segments[1]) return null
  return segments[1].slice(0, 255)
}

/**
 * Keeps only the host of a referrer — never the full URL.
 *
 * A referring URL's path and query can carry personal data (the search someone
 * typed, a private page they came from). The host answers the only question the
 * shop actually has — "where is my traffic coming from" — so that is all we
 * keep. Same-site referrers collapse to null so internal navigation doesn't
 * drown out real sources.
 */
export function referrerHost(referrer: string | null | undefined, siteHost: string): string | null {
  if (!referrer) return null
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, '').toLowerCase()
    if (!host) return null
    if (host === siteHost.replace(/^www\./, '').toLowerCase()) return null
    return host.slice(0, 255)
  } catch {
    return null
  }
}

/**
 * Buckets a User-Agent into mobile/tablet/desktop. The UA string itself is
 * discarded — only the bucket is stored.
 */
export function deviceTypeFromUserAgent(userAgent: string): DeviceType {
  const ua = userAgent.toLowerCase()
  // Order matters: iPads and Android tablets also match the mobile patterns.
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/.test(ua)) return DEVICE_TYPE.TABLET
  if (/mobi|iphone|ipod|android|blackberry|iemobile|opera mini/.test(ua)) return DEVICE_TYPE.MOBILE
  return DEVICE_TYPE.DESKTOP
}

/**
 * Crawlers, uptime monitors and preview bots. Filtering them keeps the numbers
 * honest — an uptime check every minute would otherwise read as a loyal daily
 * visitor. Missing a bot costs accuracy, never correctness.
 */
const BOT_PATTERN =
  /bot|crawl|spider|slurp|facebookexternalhit|preview|monitor|pingdom|uptime|curl|wget|python-requests|axios|node-fetch|headless|lighthouse|pagespeed|gtmetrix|semrush|ahrefs|dataprovider|scrapy|phantomjs|puppeteer|playwright/i

export function isBot(userAgent: string | null | undefined): boolean {
  if (!userAgent || userAgent.trim().length < 8) return true
  return BOT_PATTERN.test(userAgent)
}

/**
 * Honours the browser's opt-out signals.
 *
 * `Sec-GPC` is the Global Privacy Control, which several EU/US regimes treat as
 * a legally binding objection, and `DNT` is the older Do Not Track header.
 * Neither is strictly required for consent-free analytics like this one — but a
 * visitor asking not to be measured is unambiguous, and honouring it costs a
 * rounding error of traffic. The request is dropped server-side, and the
 * tracker also checks the same signals before sending.
 */
export function hasOptedOut(headers: Headers): boolean {
  return headers.get('sec-gpc') === '1' || headers.get('dnt') === '1'
}

/**
 * The client IP, used **only** as hash input and never stored.
 *
 * On Vercel the left-most x-forwarded-for entry is the real client. Falls back
 * to a constant so a missing header degrades to "one shared visitor" rather
 * than throwing — undercounting is preferable to dropping traffic.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return headers.get('x-real-ip')?.trim() || 'unknown'
}

/**
 * Country from Vercel's edge geolocation header. Country only — never city or
 * region, which combined with a timestamp gets uncomfortably close to
 * identifying someone in a small market.
 */
export function country(headers: Headers): string | null {
  const code = headers.get('x-vercel-ip-country')?.trim().toUpperCase()
  if (!code || !/^[A-Z]{2}$/.test(code)) return null
  return code
}

/**
 * The site host mixed into the visitor hash and used to spot same-site
 * referrers, from the request's Host header (port dropped).
 *
 * Both the collect route and server-side events (server actions, which have
 * headers but no request URL) derive it here, so one visitor gets the same hash
 * from either path. On Vercel this is what `request.url` carried anyway.
 */
export function siteHostFromHeaders(headers: Headers, fallback = 'localhost'): string {
  const raw = headers.get('host')?.trim()
  if (!raw) return fallback
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase() || fallback
  } catch {
    return fallback
  }
}
