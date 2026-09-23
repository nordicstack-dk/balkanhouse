import { describe, it, expect } from 'vitest'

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
} from '@/lib/analytics/request'
import { DEVICE_TYPE, PAGE_TYPE } from '@/lib/analytics/contracts'

/**
 * These functions decide what is allowed to reach the database, so most of what
 * is asserted here is what gets *thrown away*. A regression that starts keeping
 * a query string or a full referrer would be a data-protection incident, not a
 * cosmetic bug — hence the emphasis.
 */

describe('normalizePath', () => {
  it('splits the locale prefix off the path', () => {
    expect(normalizePath('/ro/produs/ABC')).toEqual({ path: '/produs/ABC', locale: 'ro' })
    expect(normalizePath('/da/shop')).toEqual({ path: '/shop', locale: 'da' })
    expect(normalizePath('/en')).toEqual({ path: '/', locale: 'en' })
  })

  it('leaves a path with no locale prefix alone', () => {
    expect(normalizePath('/shop/branza')).toEqual({ path: '/shop/branza', locale: null })
  })

  it('discards the query string and fragment', () => {
    // The main PII leak risk: order numbers, emails and search terms all end up
    // in query strings, and none of them may be stored.
    expect(normalizePath('/ro/checkout/confirmation?order=BH-2607-0042').path).toBe(
      '/checkout/confirmation',
    )
    expect(normalizePath('/ro/shop?search=jane%40example.com').path).toBe('/shop')
    expect(normalizePath('/ro/faq#a3').path).toBe('/faq')
  })

  it('accepts a full URL and keeps only the pathname', () => {
    expect(normalizePath('https://balkanhouse.dk/ro/produs/X?utm_source=fb')).toEqual({
      path: '/produs/X',
      locale: 'ro',
    })
  })

  it('normalizes slashes and trailing separators', () => {
    expect(normalizePath('/ro//shop//branza/').path).toBe('/shop/branza')
    expect(normalizePath('shop').path).toBe('/shop')
    expect(normalizePath('/').path).toBe('/')
  })

  it('caps a pathological path instead of storing it whole', () => {
    expect(normalizePath(`/ro/${'x'.repeat(5000)}`).path.length).toBeLessThanOrEqual(255)
  })
})

describe('classifyPath', () => {
  it('recognises the storefront routes', () => {
    expect(classifyPath('/')).toBe(PAGE_TYPE.HOME)
    expect(classifyPath('/shop')).toBe(PAGE_TYPE.SHOP)
    expect(classifyPath('/shop/branza')).toBe(PAGE_TYPE.CATEGORY)
    expect(classifyPath('/shop/oferte')).toBe(PAGE_TYPE.OFFERS)
    expect(classifyPath('/produs/ABC-1')).toBe(PAGE_TYPE.PRODUCT)
    expect(classifyPath('/cos')).toBe(PAGE_TYPE.CART)
    expect(classifyPath('/checkout')).toBe(PAGE_TYPE.CHECKOUT)
    expect(classifyPath('/checkout/confirmation')).toBe(PAGE_TYPE.CONFIRMATION)
    expect(classifyPath('/despre')).toBe(PAGE_TYPE.CONTENT)
    expect(classifyPath('/confidentialitate')).toBe(PAGE_TYPE.CONTENT)
  })

  it('files an unknown route under other rather than failing', () => {
    expect(classifyPath('/something-new')).toBe(PAGE_TYPE.OTHER)
  })
})

describe('productSlugFromPath', () => {
  it('reads the sku out of a product path', () => {
    expect(productSlugFromPath('/produs/BH-1234')).toBe('BH-1234')
  })

  it('returns null for anything else', () => {
    expect(productSlugFromPath('/shop')).toBeNull()
    expect(productSlugFromPath('/produs')).toBeNull()
  })
})

describe('referrerHost', () => {
  const site = 'balkanhouse.dk'

  it('keeps only the host, never the path or query', () => {
    expect(referrerHost('https://www.google.com/search?q=branza+sarat', site)).toBe('google.com')
    expect(referrerHost('https://facebook.com/groups/123', site)).toBe('facebook.com')
  })

  it('drops same-site referrers so internal navigation is not a traffic source', () => {
    expect(referrerHost('https://balkanhouse.dk/shop', site)).toBeNull()
    expect(referrerHost('https://www.balkanhouse.dk/shop', site)).toBeNull()
  })

  it('returns null for missing or unparseable referrers', () => {
    expect(referrerHost(null, site)).toBeNull()
    expect(referrerHost('', site)).toBeNull()
    expect(referrerHost('not a url', site)).toBeNull()
  })
})

describe('deviceTypeFromUserAgent', () => {
  it('separates phones, tablets and desktops', () => {
    expect(
      deviceTypeFromUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      ),
    ).toBe(DEVICE_TYPE.MOBILE)
    expect(
      deviceTypeFromUserAgent('Mozilla/5.0 (Linux; Android 13; SM-A536B) Mobile Safari/537.36'),
    ).toBe(DEVICE_TYPE.MOBILE)
    expect(
      deviceTypeFromUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/605.1.15'),
    ).toBe(DEVICE_TYPE.TABLET)
    expect(
      deviceTypeFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36'),
    ).toBe(DEVICE_TYPE.DESKTOP)
  })
})

describe('isBot', () => {
  it('rejects crawlers and monitors', () => {
    expect(isBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe(true)
    expect(isBot('Pingdom.com_bot_version_1.4')).toBe(true)
    expect(isBot('curl/8.4.0')).toBe(true)
    expect(isBot('node-fetch/1.0')).toBe(true)
    expect(isBot('HeadlessChrome/120.0.0.0')).toBe(true)
  })

  it('rejects a missing or stub user agent', () => {
    expect(isBot(null)).toBe(true)
    expect(isBot('')).toBe(true)
    expect(isBot('abc')).toBe(true)
  })

  it('accepts a real browser', () => {
    expect(
      isBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'),
    ).toBe(false)
  })
})

describe('hasOptedOut', () => {
  it('honours Global Privacy Control and Do Not Track', () => {
    expect(hasOptedOut(new Headers({ 'sec-gpc': '1' }))).toBe(true)
    expect(hasOptedOut(new Headers({ dnt: '1' }))).toBe(true)
  })

  it('does not treat an absent or zero signal as an opt-out', () => {
    expect(hasOptedOut(new Headers())).toBe(false)
    expect(hasOptedOut(new Headers({ dnt: '0' }))).toBe(false)
  })
})

describe('clientIp', () => {
  it('takes the left-most forwarded address', () => {
    expect(clientIp(new Headers({ 'x-forwarded-for': '203.0.113.7, 70.41.3.18' }))).toBe('203.0.113.7')
  })

  it('falls back rather than throwing when no header is present', () => {
    expect(clientIp(new Headers())).toBe('unknown')
  })
})

describe('country', () => {
  it('accepts a two-letter edge geolocation code', () => {
    expect(country(new Headers({ 'x-vercel-ip-country': 'dk' }))).toBe('DK')
  })

  it('rejects anything that is not a country code', () => {
    expect(country(new Headers())).toBeNull()
    expect(country(new Headers({ 'x-vercel-ip-country': 'XYZ' }))).toBeNull()
  })
})
