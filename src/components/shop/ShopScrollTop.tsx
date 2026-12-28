'use client'

import { useEffect, useRef } from 'react'
import { useSearchParams } from 'next/navigation'

import { usePathname } from '@/i18n/navigation'

/*
 * Where the shop comes to rest after the customer picks another category.
 *
 * Next's own scrolling does not fit this page. It moves only when the new
 * page's first element has left the viewport, and then puts that element at the
 * very top of the window: underneath the sticky site header, with the category
 * title (which lives in the layout, above the page) scrolled out of sight. And
 * an element that merely sits behind the header counts as visible, so nothing
 * moves at all.
 *
 * So the category links opt out of it (`scroll={false}`) and ask for this
 * instead: once the new category is on screen, bring the top of the shop — the
 * category row on a phone, the title and sidebar on a desktop — to just below
 * the header. If that is already in view, nothing moves.
 */

/** Marks the element the shop scrolls back to; set in the shop layout. */
export const SHOP_TOP_ATTRIBUTE = 'data-shop-top'
/** Marks the sticky site header, whose height the scroll has to clear. */
export const SITE_HEADER_ATTRIBUTE = 'data-site-header'

/** Breathing room between the header and the top of the shop. */
const GAP_PX = 16

/*
 * Set by the link that starts the navigation, consumed when it lands. A flag
 * rather than "any route change in the shop", so Back and Forward keep the
 * position the browser restores for them.
 */
let requested = false

/** For a link that leads to another list: settle the scroll once it arrives. */
export function requestShopScrollTop(): void {
  requested = true
}

/** Bring the top of the shop to just below the site header, if it is above it. */
export function settleShopScroll(): void {
  const top = document.querySelector(`[${SHOP_TOP_ATTRIBUTE}]`)
  if (!top) return

  const header = document.querySelector(`[${SITE_HEADER_ATTRIBUTE}]`)
  const headerBottom = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0
  const topEdge = top.getBoundingClientRect().top
  if (topEdge >= headerBottom) return

  // Instant, despite the site-wide `scroll-behavior: smooth`: the products have
  // just been swapped, so this is a new view rather than a place further up the
  // old one, and a long list would otherwise scroll past in a blur.
  window.scrollTo({
    top: Math.max(0, window.scrollY + topEdge - headerBottom - GAP_PX),
    behavior: 'instant',
  })
}

/** Renders nothing. Mounted once in the shop layout, inside a Suspense boundary. */
export function ShopScrollTop() {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const location = `${pathname}?${searchParams}`
  const previous = useRef(location)

  useEffect(() => {
    // A request still pending when the customer goes Back or Forward belongs to
    // a navigation that never landed.
    const cancel = () => {
      requested = false
    }
    window.addEventListener('popstate', cancel)
    return () => {
      window.removeEventListener('popstate', cancel)
      requested = false
    }
  }, [])

  useEffect(() => {
    if (previous.current === location) return
    previous.current = location
    if (!requested) return
    requested = false
    settleShopScroll()
  }, [location])

  return null
}
