import { ORDER_STATUS } from '@/lib/contracts'
import { createLogger } from '@/lib/log'
import type { Payload, Where } from 'payload'

const log = createLogger('privacy-retention')

/**
 * Customer data retention (audit item 29).
 *
 * Runs from the existing cron route, and only when a retention period in
 * months is filled in under Site Settings; with the field empty it does
 * nothing at all. For every person (keyed by order email) whose LAST order is
 * older than the period, it blanks the personal data on their orders, on their
 * customer record and in the recipient field of their order emails.
 *
 * - Orders are never deleted: amounts, lines, dates, status and the order
 *   number stay for bookkeeping (the Danish bookkeeping act requires 5 years).
 *   The internal `notes` field is left as it is (refund references).
 * - People with an order still open (awaiting confirmation or payment, or paid
 *   but not shipped) are skipped and counted.
 * - Idempotent: every blanked row gets `anonymisedAt` and is never selected
 *   again; a second run changes nothing.
 * - Bounded: at most `batchSize` people are handled per run (old orders are
 *   scanned in pages by id), so a large backlog drains over several cron runs.
 */

export const ANONYMISED_NAME = 'Anonymised'
const OPEN_STATUSES = new Set<string>([
  ORDER_STATUS.AWAITING_CONFIRMATION,
  ORDER_STATUS.AWAITING_PAYMENT,
  ORDER_STATUS.PAID,
])

export type AnonymiseResult = {
  configured: boolean
  retentionMonths: number | null
  cutoff: string | null
  people: number
  orders: number
  customers: number
  emailRows: number
  skippedOpenOrders: number
}

export type AnonymiseDeps = {
  payload?: Payload
  now?: () => Date
  batchSize?: number
}

type OrderRow = {
  id: number
  customerEmail?: string | null
  createdAt: string
  status?: string | null
  anonymisedAt?: string | null
}

type CustomerRow = { id: number; email?: string | null; createdAt: string }

/** A positive whole number of months, or null when the field is empty or invalid. */
export function retentionMonthsFrom(settings: unknown): number | null {
  const value = (settings as { customerDataRetentionMonths?: unknown } | null)?.customerDataRetentionMonths
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** `now` minus whole calendar months (UTC). */
export function retentionCutoff(now: Date, months: number): Date {
  const cutoff = new Date(now.getTime())
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months)
  return cutoff
}

/** Old-order pages scanned per run (each of `batchSize` orders). */
const MAX_PAGES = 50

const SYSTEM_CONTEXT = { systemTransition: true, skipStatusEmail: true, anonymisation: true }

async function anonymiseOrder(payload: Payload, order: OrderRow, at: string): Promise<void> {
  await payload.update({
    collection: 'orders',
    id: order.id,
    depth: 0,
    context: SYSTEM_CONTEXT,
    data: {
      customerFirstName: ANONYMISED_NAME,
      customerLastName: ANONYMISED_NAME,
      customerPhone: '-',
      customerEmail: `anonymised+o${order.id}@anonymised.invalid`,
      customerAddress: { street: null, city: null, postalCode: null },
      pickupNotes: null,
      anonymisedAt: at,
    },
  })
}

async function anonymiseCustomer(payload: Payload, customer: CustomerRow, at: string): Promise<void> {
  await payload.update({
    collection: 'customers',
    id: customer.id,
    depth: 0,
    context: SYSTEM_CONTEXT,
    data: {
      firstName: ANONYMISED_NAME,
      lastName: ANONYMISED_NAME,
      phone: '-',
      email: `anonymised+c${customer.id}@anonymised.invalid`,
      address: { street: null, city: null, postalCode: null },
      newsletterOptIn: false,
      anonymisedAt: at,
    },
  })
}

async function blankEmailRecipients(payload: Payload, orderIds: number[]): Promise<number> {
  if (!orderIds.length) return 0
  const result = await payload.update({
    collection: 'order-emails',
    where: { order: { in: orderIds } },
    depth: 0,
    data: { to: null },
  })
  return result.docs?.length ?? 0
}

/** Blank one person (by order email) if their last order is old and none is open. */
async function anonymisePerson(
  payload: Payload,
  email: string,
  cutoff: Date,
  at: string,
  result: AnonymiseResult,
): Promise<void> {
  const all = (
    await payload.find({
      collection: 'orders',
      where: { customerEmail: { equals: email } },
      pagination: false,
      depth: 0,
    })
  ).docs as OrderRow[]

  // A more recent order means the person is still within the period.
  if (all.some((o) => new Date(o.createdAt) >= cutoff)) return
  const pending = all.filter((o) => !o.anonymisedAt)
  if (!pending.length) return
  if (pending.some((o) => OPEN_STATUSES.has(o.status ?? ''))) {
    result.skippedOpenOrders += 1
    return
  }

  for (const order of pending) await anonymiseOrder(payload, order, at)
  result.orders += pending.length
  result.emailRows += await blankEmailRecipients(
    payload,
    pending.map((o) => o.id),
  )

  const customers = (
    await payload.find({
      collection: 'customers',
      where: { and: [{ email: { equals: email } }, { anonymisedAt: { exists: false } }] },
      pagination: false,
      depth: 0,
    })
  ).docs as CustomerRow[]
  for (const customer of customers) await anonymiseCustomer(payload, customer, at)
  result.customers += customers.length
  result.people += 1
}

export async function anonymiseInactiveCustomers(deps: AnonymiseDeps = {}): Promise<AnonymiseResult> {
  const payload =
    deps.payload ?? (await (await import('@/lib/payload')).getPayloadClient())
  const now = deps.now?.() ?? new Date()
  const batchSize = deps.batchSize ?? 200

  const settings = await payload.findGlobal({ slug: 'settings', depth: 0 })
  const months = retentionMonthsFrom(settings)
  const result: AnonymiseResult = {
    configured: months != null,
    retentionMonths: months,
    cutoff: null,
    people: 0,
    orders: 0,
    customers: 0,
    emailRows: 0,
    skippedOpenOrders: 0,
  }
  if (months == null) return result

  const cutoff = retentionCutoff(now, months)
  result.cutoff = cutoff.toISOString()
  const at = now.toISOString()
  const notAnonymised: Where = { anonymisedAt: { exists: false } }

  // 1. People with old orders: everyone whose LAST order is before the cutoff.
  //    Old orders are scanned in pages by id, and only people actually
  //    anonymised count toward the batch, so people who are skipped for good
  //    (a recent or open order) never starve the ones behind them.
  const seen = new Set<string>()
  let cursor = 0
  for (let page = 0; page < MAX_PAGES && result.people < batchSize; page += 1) {
    const oldOrders = (
      await payload.find({
        collection: 'orders',
        where: {
          and: [
            { createdAt: { less_than: cutoff.toISOString() } },
            notAnonymised,
            { id: { greater_than: cursor } },
          ],
        },
        sort: 'id',
        limit: batchSize,
        depth: 0,
      })
    ).docs as OrderRow[]
    if (!oldOrders.length) break
    cursor = oldOrders[oldOrders.length - 1].id

    for (const candidate of oldOrders) {
      const email = candidate.customerEmail?.trim()
      // Skip rows already blanked earlier in this run (same person).
      if (candidate.anonymisedAt || !email || seen.has(email) || result.people >= batchSize) continue
      seen.add(email)
      await anonymisePerson(payload, email, cutoff, at, result)
    }
    if (oldOrders.length < batchSize) break
  }

  // 2. Old customer records with no order left under their email (for
  //    example the order email was corrected later).
  const oldCustomers = (
    await payload.find({
      collection: 'customers',
      where: { and: [{ createdAt: { less_than: cutoff.toISOString() } }, notAnonymised] },
      sort: 'createdAt',
      limit: batchSize,
      depth: 0,
    })
  ).docs as CustomerRow[]
  for (const customer of oldCustomers) {
    const email = customer.email?.trim()
    if (email) {
      const live = await payload.find({
        collection: 'orders',
        where: { and: [{ customerEmail: { equals: email } }, notAnonymised] },
        limit: 1,
        depth: 0,
      })
      if (live.docs.length) continue // handled with their orders above, now or on a later run
    }
    await anonymiseCustomer(payload, customer, at)
    result.customers += 1
  }

  log.info('retention run', { ...result })
  return result
}
