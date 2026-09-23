import { headers } from 'next/headers'
import { NextResponse } from 'next/server'

import { getRetentionStatus, purgeAnalytics } from '@/lib/analytics/purge'
import { getPayloadClient } from '@/lib/payload'

/**
 * Manual retention purge, triggered by the button on the statistics dashboard.
 *
 * Authenticated as a signed-in admin, the same way the other admin actions in
 * this folder are. It deletes expired analytics events and stale hashing salts
 * — never anything else, and never rows inside the retention window, so the
 * worst a stray click can do is bring forward a deletion that was going to
 * happen anyway.
 *
 * The same work also runs by itself once a day off the back of salt rotation
 * (see lib/analytics/visitor-hash.ts); this endpoint exists so an operator can
 * do it on demand and see the result.
 */
export const maxDuration = 60

export async function POST() {
  try {
    const payload = await getPayloadClient()
    const { user } = await payload.auth({ headers: await headers() })

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const result = await purgeAnalytics()
    // Hand back the refreshed counters so the panel can update without a
    // full page reload.
    const status = await getRetentionStatus()

    return NextResponse.json({ ...result, status })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Purge failed'
    console.error('[purge-analytics]', error)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
