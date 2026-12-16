'use client'

import { ANALYTICS_COLLECT_PATH } from './contracts'

/**
 * Browser-side beacon.
 *
 * Two rules shape this file:
 *
 *  1. **Nothing is written to the device.** No cookie, no localStorage, no
 *     sessionStorage, no IndexedDB. The per-pageview id lives in a React ref
 *     and dies with the page. This is what keeps the storefront outside the
 *     scope of ePrivacy Art. 5(3) — and therefore free of a consent banner — so
 *     any future change that persists something here must come with a banner.
 *
 *  2. **Tracking never affects the page.** Every send is fire-and-forget with
 *     errors swallowed; a blocked request, an offline visitor or an ad blocker
 *     eating the endpoint must all be invisible to the shopper.
 */

type Payload = {
  type: 'pageview' | 'add_to_cart' | 'duration'
  path?: string
  referrer?: string | null
  viewId?: string | null
  productSku?: string | null
  durationMs?: number | null
}

/**
 * Mirrors the server's header check on the client.
 *
 * The server honours Sec-GPC/DNT too, so this is redundant for correctness —
 * but checking here means an opted-out visitor's browser never makes the
 * request in the first place, rather than trusting us to discard it.
 */
export function optedOut(): boolean {
  if (typeof navigator === 'undefined') return true
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean
    doNotTrack?: string
  }
  if (nav.globalPrivacyControl === true) return true
  const dnt =
    nav.doNotTrack ??
    (window as unknown as { doNotTrack?: string }).doNotTrack
  return dnt === '1' || dnt === 'yes'
}

/**
 * Posts one event.
 *
 * `keepalive` lets the request outlive the page, which matters for the
 * add-to-cart that immediately navigates to the cart. `sendBeacon` is preferred
 * during unload, where browsers are stricter about in-flight fetches.
 */
export function send(payload: Payload, opts: { beacon?: boolean } = {}): void {
  if (typeof window === 'undefined' || optedOut()) return

  const body = JSON.stringify(payload)

  try {
    if (opts.beacon && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(ANALYTICS_COLLECT_PATH, new Blob([body], { type: 'application/json' }))
      return
    }

    void fetch(ANALYTICS_COLLECT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: true,
      // No credentials: the endpoint is anonymous and has no use for cookies.
      credentials: 'omit',
    }).catch(() => {})
  } catch {
    // Blocked by an extension, offline, quota exhausted — all non-events.
  }
}

/**
 * Records that a product went into the cart. Called from the cart provider, the
 * single place every add funnels through, so grid cards and the product page
 * are both covered without instrumenting each button.
 */
export function trackAddToCart(productSku: string | null | undefined): void {
  send({
    type: 'add_to_cart',
    path: window.location.pathname,
    productSku: productSku ?? null,
  })
}

/**
 * @deprecated No-op. `order_placed` is recorded server-side when the order is
 * created, and the collect endpoint rejects it (security review INPUT-6). Kept
 * only so the now-unused OrderPlacedTracker component still compiles until it
 * is removed.
 */
export function trackOrderPlaced(): void {}
