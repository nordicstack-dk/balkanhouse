import { analyticsIngestDisabled, ingest } from '@/lib/analytics/ingest'
import { siteHostFromHeaders } from '@/lib/analytics/request'

/**
 * The storefront's tracking beacon.
 *
 * Deliberately uninformative: every request gets 204 No Content, whether it was
 * stored, dropped as a bot, refused for an opt-out header or failed outright.
 * The browser has nothing useful to do with the answer, and a silent endpoint
 * gives a prober no signal about what is and isn't recorded.
 *
 * Only pageviews, add-to-cart and duration updates are accepted here; an order
 * is recorded server-side when it is created (security review INPUT-6).
 *
 * Short cap — this must stay far below the page's own budget, since the beacon
 * can be sent during unload.
 */
export const maxDuration = 10

// Always run per-request; there is nothing cacheable about a write endpoint.
export const dynamic = 'force-dynamic'

const NO_CONTENT = { status: 204 } as const

export async function POST(request: Request): Promise<Response> {
  // Kill switch (ANALYTICS_INGEST_DISABLED=true), see analyticsIngestDisabled.
  if (analyticsIngestDisabled()) return new Response(null, NO_CONTENT)
  try {
    // Same derivation as server-side events, so both hash a visitor alike.
    const siteHost = siteHostFromHeaders(request.headers, new URL(request.url).hostname)

    // Bounded read: an oversized body is dropped rather than parsed. The real
    // payload is a few hundred bytes.
    const raw = await request.text()
    if (raw.length > 4096) return new Response(null, NO_CONTENT)

    const body: unknown = raw ? JSON.parse(raw) : null

    await ingest(body, request.headers, siteHost)
  } catch {
    // Malformed JSON, an aborted unload request, anything: answer the same.
  }

  return new Response(null, NO_CONTENT)
}
