import { timingSafeEqual } from 'node:crypto'

import { purgeAnalytics } from '@/lib/analytics/purge'
import { anonymiseInactiveCustomers } from '@/lib/privacy/anonymise-customers'
import { expirePaymentLinks } from '@/lib/orders/expire-payment-links'

// Give the cron room to drain a backlog without the platform killing it
// mid-batch; expirePaymentLinks also self-limits to a time budget (audit F21).
export const maxDuration = 60

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function verifyCronAuth(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    return false
  }

  const auth = request.headers.get('authorization')?.trim() ?? ''
  // Constant-time comparison (audit F10).
  return safeEqual(auth, `Bearer ${secret}`)
}

async function handle(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    console.error('[expire-payment-links] CRON_SECRET is not configured')
    return Response.json({ error: 'Cron not configured' }, { status: 503 })
  }

  if (!verifyCronAuth(request)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Analytics retention runs on the same schedule (audit item 29), so expired
  // salts and events are removed even on days with no storefront traffic
  // (the traffic-driven purge needs a visit). Independent of the link expiry:
  // a failure here is logged and reported, never fatal for the run.
  let purge: Awaited<ReturnType<typeof purgeAnalytics>> | { error: string }
  try {
    purge = await purgeAnalytics()
  } catch (err) {
    console.error('[cron] analytics purge failed', err)
    purge = { error: 'analytics purge failed' }
  }

  // Customer data retention (audit item 29): does nothing unless a retention
  // period is filled in under Site Settings → Privacy. Never deletes orders.
  let retention: Awaited<ReturnType<typeof anonymiseInactiveCustomers>> | { error: string }
  try {
    retention = await anonymiseInactiveCustomers()
  } catch (err) {
    console.error('[cron] customer data retention failed', err)
    retention = { error: 'customer data retention failed' }
  }

  try {
    const result = await expirePaymentLinks()
    return Response.json({
      expired: result.expired,
      orderNumbers: result.orderNumbers,
      ...(result.skipped.length > 0 ? { skipped: result.skipped } : {}),
      analyticsPurge: purge,
      customerRetention: retention,
    })
  } catch (err) {
    console.error('[expire-payment-links] cron failed', err)
    return Response.json({ error: 'Cron job failed' }, { status: 500 })
  }
}

export async function GET(request: Request) {
  return handle(request)
}

export async function POST(request: Request) {
  return handle(request)
}
