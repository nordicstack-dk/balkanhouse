'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

import { optedOut, send } from '@/lib/analytics/client'

/**
 * Records a page view per route, and how long that page was actually looked at.
 *
 * Mounted once in the storefront layout. Because the shop is an App Router SPA,
 * there is no page load to hook — the pathname changing *is* the navigation, so
 * that is what drives both the new view and the previous page's exit beacon.
 *
 * "Time on page" here means **visible** time: the timer runs only while the tab
 * is foregrounded. A tab left open in the background all afternoon reports the
 * seconds someone actually spent reading, not the hours the tab existed, which
 * is the difference between a usable retention number and a meaningless one.
 *
 * Nothing is stored on the device — the view id lives in a ref for the lifetime
 * of the page and is gone on reload. See lib/analytics/client.ts.
 */
export function AnalyticsTracker() {
  const pathname = usePathname()

  // Identifies the current pageview row so the exit beacon can attach a
  // duration to it. Regenerated per navigation, never persisted.
  const viewIdRef = useRef<string | null>(null)
  // Visible milliseconds accumulated on the current page.
  const visibleMsRef = useRef(0)
  // When the current visible stretch began; null while the tab is hidden.
  const visibleSinceRef = useRef<number | null>(null)
  // Guards against a duration being sent twice for one view (e.g. pagehide
  // firing after a visibilitychange has already flushed).
  const flushedRef = useRef(false)

  useEffect(() => {
    if (optedOut()) return

    const viewId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`

    viewIdRef.current = viewId
    visibleMsRef.current = 0
    visibleSinceRef.current = document.visibilityState === 'visible' ? performance.now() : null
    flushedRef.current = false

    send({
      type: 'pageview',
      path: pathname,
      // Same-site referrers are discarded server-side, so internal navigation
      // does not pollute the traffic-source report.
      referrer: document.referrer || null,
      viewId,
    })

    /** Stops the visible-time clock and banks the elapsed stretch. */
    const pause = () => {
      if (visibleSinceRef.current !== null) {
        visibleMsRef.current += performance.now() - visibleSinceRef.current
        visibleSinceRef.current = null
      }
    }

    const resume = () => {
      if (visibleSinceRef.current === null) visibleSinceRef.current = performance.now()
    }

    /**
     * Sends the accumulated time. Uses sendBeacon because this runs during
     * unload, where a normal fetch is routinely cancelled.
     */
    const flush = () => {
      if (flushedRef.current) return
      pause()
      const durationMs = Math.round(visibleMsRef.current)
      // Sub-second views are almost always a bounce-through or a redirect;
      // recording them as "time on page" would drag every average down.
      if (durationMs < 1000) return
      flushedRef.current = true
      send({ type: 'duration', viewId, durationMs }, { beacon: true })
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // A backgrounded tab on mobile is frequently never resumed — the OS
        // discards it outright — so this is the last reliable moment to report.
        flush()
      } else {
        resume()
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', flush)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', flush)
      // Client-side navigation away from this page: same accounting, but the
      // page is not unloading so a keepalive fetch is enough.
      if (!flushedRef.current) {
        pause()
        const durationMs = Math.round(visibleMsRef.current)
        if (durationMs >= 1000) {
          flushedRef.current = true
          send({ type: 'duration', viewId, durationMs })
        }
      }
    }
  }, [pathname])

  return null
}
