'use client'

import { useEffect, useRef } from 'react'

import { trackOrderPlaced } from '@/lib/analytics/client'

/**
 * Marks the end of the funnel, from the order confirmation page.
 *
 * Fires client-side rather than from the order-creation code on purpose: the
 * visitor hash only exists in a browser request, and deriving one server-side
 * during checkout would mean linking an order to a tracked visitor — exactly
 * the join this design keeps out of the database. Nothing about the order is
 * sent, not even its number; the event says only "a visit ended in a purchase".
 *
 * Refreshing the page fires it again, which is harmless: the funnel counts
 * *visits containing* an order, not order events, so a repeat within the same
 * visit changes nothing.
 */
export function OrderPlacedTracker() {
  const sent = useRef(false)

  useEffect(() => {
    if (sent.current) return
    sent.current = true
    trackOrderPlaced()
  }, [])

  return null
}
