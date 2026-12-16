import { describe, it, expect, vi } from 'vitest'

import { ORDER_STATUS } from '@/lib/contracts'
import { expirePaymentLinks } from '@/lib/orders/expire-payment-links'
import type { ChargeInfo } from '@/lib/payment/types'

const NOW = new Date('2026-12-16T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString()

type FakeOrder = {
  id: number
  orderNumber: string
  status: string
  paymentLinkSentAt: string | null
  paymentReference: string | null
  totalDkk: number
  customerEmail: string
}

const order = (id: number, sentHoursAgo: number, extra: Partial<FakeOrder> = {}): FakeOrder => ({
  id,
  orderNumber: `BH-${id}`,
  status: ORDER_STATUS.AWAITING_PAYMENT,
  paymentLinkSentAt: hoursAgo(sentHoursAgo),
  paymentReference: `cs_${id}`,
  totalDkk: 100,
  customerEmail: '',
  ...extra,
})

/**
 * Payload stub over an in-memory order table. find() serves the cron's keyset
 * query (awaiting_payment, id > cursor); update() honours the status guard in
 * \`where\`, like the real conditional update.
 */
function mockPayload(orders: FakeOrder[]) {
  const rows = new Map(orders.map((o) => [o.id, { ...o }]))
  const updates: { where?: unknown; id?: number; data: Record<string, unknown> }[] = []
  return {
    rows,
    updates,
    find: vi.fn(async (args: { where: { and: Record<string, { greater_than?: number }>[] } }) => {
      const cursor = args.where.and.find((c) => 'id' in c)?.id?.greater_than ?? 0
      const docs = [...rows.values()]
        .filter((o) => o.status === ORDER_STATUS.AWAITING_PAYMENT && o.paymentLinkSentAt && o.id > cursor)
        .sort((a, b) => a.id - b.id)
      return { docs }
    }),
    findByID: vi.fn(async (args: { id: number }) => ({ ...rows.get(args.id) })),
    update: vi.fn(
      async (args: {
        id?: number
        where?: { id: { equals: number }; status?: { equals: string } }
        data: Record<string, unknown>
      }) => {
        updates.push(args)
        const id = args.id ?? args.where!.id.equals
        const row = rows.get(id)!
        if (args.where?.status && row.status !== args.where.status.equals) return { docs: [] }
        Object.assign(row, args.data)
        return args.where ? { docs: [{ ...row }] } : { ...row }
      },
    ),
    create: vi.fn(async () => ({})),
  }
}

function gateway(charges: Record<string, ChargeInfo | null | Error>) {
  return {
    createPaymentLink: vi.fn(),
    handleWebhook: vi.fn(),
    cancelPaymentSession: vi.fn(async () => ({ ok: true as const })),
    getCharge: vi.fn(async (handle: string) => {
      const charge = charges[handle] ?? null
      if (charge instanceof Error) throw charge
      return charge
    }),
  }
}

describe('expirePaymentLinks (audit items 5, 41)', () => {
  it('cancels only links older than the expiry, withdrawing the session first', async () => {
    const payload = mockPayload([order(1, 100), order(2, 10)])
    const gw = gateway({})
    const result = await expirePaymentLinks({
      payload: payload as never,
      gateway: gw as never,
      now: () => NOW,
    })
    expect(result).toEqual({ expired: 1, orderNumbers: ['BH-1'], skipped: [] })
    expect(payload.rows.get(1)!.status).toBe(ORDER_STATUS.CANCELLED)
    expect(payload.rows.get(2)!.status).toBe(ORDER_STATUS.AWAITING_PAYMENT)
    expect(gw.cancelPaymentSession.mock.calls[0]).toEqual(['cs_1'])
  })

  it('marks an expired-looking order paid when the gateway shows it was paid', async () => {
    const payload = mockPayload([order(3, 100)])
    const gw = gateway({ '3': { state: 'settled', amountMinor: 10000, currency: 'DKK' } })
    const result = await expirePaymentLinks({ payload: payload as never, gateway: gw as never, now: () => NOW })
    expect(result.expired).toBe(0)
    expect(payload.rows.get(3)!.status).toBe(ORDER_STATUS.PAID)
    expect(gw.cancelPaymentSession).not.toHaveBeenCalled()
  })

  it('skips an order when the charge check fails, leaving it for the next run', async () => {
    const payload = mockPayload([order(4, 100)])
    const gw = gateway({ '4': new Error('Frisbii getCharge failed (503)') })
    const result = await expirePaymentLinks({ payload: payload as never, gateway: gw as never, now: () => NOW })
    expect(result.skipped).toEqual([{ orderNumber: 'BH-4', error: 'Frisbii getCharge failed (503)' }])
    expect(payload.rows.get(4)!.status).toBe(ORDER_STATUS.AWAITING_PAYMENT)
  })

  it('never cancels an order that was paid between the read and the write', async () => {
    const payload = mockPayload([order(5, 100)])
    const gw = gateway({})
    // The payment lands while the session is being cancelled.
    gw.cancelPaymentSession.mockImplementation(async () => {
      payload.rows.get(5)!.status = ORDER_STATUS.PAID
      return { ok: true as const }
    })
    const result = await expirePaymentLinks({ payload: payload as never, gateway: gw as never, now: () => NOW })
    expect(result.expired).toBe(0)
    expect(payload.rows.get(5)!.status).toBe(ORDER_STATUS.PAID)
  })
})
