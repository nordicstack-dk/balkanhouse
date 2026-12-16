import { EMAIL_STATUS, ORDER_STATUS, type OrderStatus } from '@/lib/contracts'
import { getPayloadClient } from '@/lib/payload'
import type { Where } from 'payload'

type BucketDefinition = {
  key: string
  label: string
  action: string
  collection: 'orders' | 'order-emails'
  where: Where
  href: string
}

export function ordersListHref(status: OrderStatus): string {
  return `/admin/collections/orders?where[status][equals]=${status}`
}

/**
 * Things that wait on the shop, not on the customer. `awaiting_payment` is
 * deliberately absent: that one waits on the customer paying, so counting it
 * here would train the operator to ignore the panel.
 */
const ACTIONABLE: BucketDefinition[] = [
  {
    key: 'payment-alert',
    label: 'Payment needs checking',
    action: 'Amount mismatch or payment on a cancelled order — see the Payment tab',
    // Set by the payment webhook / return path (audit items 1 and 3); the
    // operator clears it after resolving.
    collection: 'orders',
    where: {
      and: [{ paymentAlert: { exists: true } }, { paymentAlert: { not_equals: '' } }],
    },
    href: '/admin/collections/orders?where[paymentAlert][exists]=true',
  },
  {
    key: ORDER_STATUS.AWAITING_CONFIRMATION,
    label: 'Awaiting confirmation',
    action: 'Confirm, then send the payment link',
    collection: 'orders',
    where: { status: { equals: ORDER_STATUS.AWAITING_CONFIRMATION } },
    href: ordersListHref(ORDER_STATUS.AWAITING_CONFIRMATION),
  },
  {
    key: ORDER_STATUS.PAID,
    label: 'Paid — ready to ship',
    action: 'Dispatch, then mark as shipped',
    collection: 'orders',
    where: { status: { equals: ORDER_STATUS.PAID } },
    href: ordersListHref(ORDER_STATUS.PAID),
  },
  {
    key: 'email-failed',
    label: 'Emails not delivered',
    action: 'Open the order, Email activity tab, and resend',
    // Every non-ok send writes a failed row (audit item 19); bounces arrive
    // through the Resend webhook. A successful resend sets resolvedAt.
    collection: 'order-emails',
    where: {
      and: [
        { status: { in: [EMAIL_STATUS.FAILED, EMAIL_STATUS.BOUNCED] } },
        { resolvedAt: { exists: false } },
      ],
    },
    href: '/admin/collections/order-emails?where[status][in][0]=failed&where[status][in][1]=bounced&where[resolvedAt][exists]=false',
  },
]

export type AttentionBucket = {
  key: string
  label: string
  action: string
  count: number
  /** Creation date of the longest-waiting order in this bucket. */
  oldestAt: string | null
  /** Deep link into the orders list, pre-filtered to this bucket. */
  href: string
}

export type OrdersAttention = {
  buckets: AttentionBucket[]
  total: number
}

/**
 * One query per bucket: `find` with limit 1 sorted oldest-first yields both the
 * total and the longest-waiting order, so the panel costs one query per bucket
 * rather than a count plus a lookup for each.
 */
export async function getOrdersNeedingAttention(): Promise<OrdersAttention> {
  const payload = await getPayloadClient()

  const buckets = await Promise.all(
    ACTIONABLE.map(
      async ({ key, label, action, collection, where, href }): Promise<AttentionBucket> => {
        const result = await payload.find({
          collection,
          where,
          sort: 'createdAt',
          limit: 1,
          depth: 0,
        })

        return {
          key,
          label,
          action,
          count: result.totalDocs,
          oldestAt: result.docs[0]?.createdAt ?? null,
          href,
        }
      },
    ),
  )

  return {
    buckets,
    total: buckets.reduce((sum, b) => sum + b.count, 0),
  }
}

/** Compact age for the longest-waiting order, e.g. "4 days". */
export function waitingFor(oldestAt: string | null): string | null {
  if (!oldestAt) return null
  const ms = Date.now() - new Date(oldestAt).getTime()
  if (!Number.isFinite(ms) || ms < 0) return null

  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h`
  const days = Math.floor(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}
