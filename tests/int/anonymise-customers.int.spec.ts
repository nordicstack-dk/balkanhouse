import { describe, it, expect, vi } from 'vitest'

import { ORDER_STATUS } from '@/lib/contracts'
import {
  ANONYMISED_NAME,
  anonymiseInactiveCustomers,
  retentionCutoff,
  retentionMonthsFrom,
} from '@/lib/privacy/anonymise-customers'

type Row = Record<string, unknown> & { id: number }

/** Just enough of Payload's where language for the job's queries. */
function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true
  if (Array.isArray(where.and)) return (where.and as Record<string, unknown>[]).every((w) => matches(row, w))
  return Object.entries(where).every(([field, cond]) => {
    const value = row[field]
    const c = cond as Record<string, unknown>
    if ('equals' in c) return value === c.equals
    if ('in' in c) return (c.in as unknown[]).includes(value)
    if ('less_than' in c) return String(value) < String(c.less_than)
    if ('greater_than' in c) return Number(value) > Number(c.greater_than)
    if ('exists' in c) return c.exists ? value != null : value == null
    throw new Error(`unsupported condition on ${field}`)
  })
}

function mockPayload(data: { orders: Row[]; customers: Row[]; emails: Row[] }, settings: Record<string, unknown>) {
  const tables: Record<string, Row[]> = {
    orders: data.orders,
    customers: data.customers,
    'order-emails': data.emails,
  }
  const writes: { collection: string; id?: number; data: Record<string, unknown> }[] = []
  return {
    tables,
    writes,
    findGlobal: vi.fn(async () => settings),
    find: vi.fn(async (a: { collection: string; where?: Record<string, unknown>; limit?: number }) => {
      const docs = tables[a.collection].filter((r) => matches(r, a.where))
      return { docs: a.limit ? docs.slice(0, a.limit) : docs }
    }),
    update: vi.fn(
      async (a: { collection: string; id?: number; where?: Record<string, unknown>; data: Record<string, unknown> }) => {
        writes.push({ collection: a.collection, id: a.id, data: a.data })
        const rows = tables[a.collection].filter((r) => (a.id != null ? r.id === a.id : matches(r, a.where)))
        for (const r of rows) Object.assign(r, a.data)
        return a.id != null ? rows[0] : { docs: rows }
      },
    ),
    delete: vi.fn(),
  }
}

const NOW = new Date('2026-12-16T12:00:00Z')
const order = (id: number, email: string, createdAt: string, status: string = ORDER_STATUS.SHIPPED): Row => ({
  id,
  customerEmail: email,
  customerFirstName: 'Ana',
  customerLastName: 'Pop',
  customerPhone: '+45 11 22 33 44',
  customerAddress: { street: 'Gade 1', city: 'K', postalCode: '2100' },
  pickupNotes: 'after 5',
  totalDkk: 100,
  status,
  createdAt,
})

function fixture() {
  return {
    orders: [
      order(1, 'old@example.invalid', '2024-01-10T10:00:00Z'),
      order(2, 'old@example.invalid', '2024-03-10T10:00:00Z', ORDER_STATUS.CANCELLED),
      order(3, 'recent@example.invalid', '2024-02-01T10:00:00Z'),
      order(4, 'recent@example.invalid', '2026-11-01T10:00:00Z'),
      order(5, 'open@example.invalid', '2024-01-05T10:00:00Z', ORDER_STATUS.PAID),
    ],
    customers: [
      { id: 10, email: 'old@example.invalid', firstName: 'Ana', createdAt: '2024-01-10T10:00:00Z' },
      { id: 11, email: 'recent@example.invalid', firstName: 'Bo', createdAt: '2024-02-01T10:00:00Z' },
      { id: 12, email: 'orphan@example.invalid', firstName: 'Cy', createdAt: '2023-05-01T10:00:00Z' },
    ],
    emails: [
      { id: 100, order: 1, to: 'old@example.invalid' },
      { id: 101, order: 4, to: 'recent@example.invalid' },
    ],
  }
}

describe('customer data retention (audit item 29)', () => {
  it('reads only a positive whole number of months', () => {
    expect(retentionMonthsFrom({ customerDataRetentionMonths: 24 })).toBe(24)
    expect(retentionMonthsFrom({ customerDataRetentionMonths: null })).toBeNull()
    expect(retentionMonthsFrom({ customerDataRetentionMonths: 0 })).toBeNull()
    expect(retentionMonthsFrom({ customerDataRetentionMonths: 1.5 })).toBeNull()
    expect(retentionMonthsFrom(null)).toBeNull()
    expect(retentionCutoff(NOW, 24).toISOString()).toBe('2024-12-16T12:00:00.000Z')
  })

  it('does nothing at all while the Settings field is empty', async () => {
    const payload = mockPayload(fixture(), { customerDataRetentionMonths: null })
    const result = await anonymiseInactiveCustomers({ payload: payload as never, now: () => NOW })
    expect(result).toMatchObject({ configured: false, orders: 0, customers: 0 })
    expect(payload.find).not.toHaveBeenCalled()
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('blanks people whose last order is older than the period, and nobody else', async () => {
    const payload = mockPayload(fixture(), { customerDataRetentionMonths: 24 })
    const result = await anonymiseInactiveCustomers({ payload: payload as never, now: () => NOW })

    expect(result).toMatchObject({
      configured: true,
      people: 1,
      orders: 2,
      customers: 2, // old@ with their orders, and the orphan record
      emailRows: 1,
      skippedOpenOrders: 1,
    })
    const [o1, o2, o3, o4, o5] = payload.tables.orders
    for (const o of [o1, o2]) {
      expect(o.customerFirstName).toBe(ANONYMISED_NAME)
      expect(o.customerPhone).toBe('-')
      expect(String(o.customerEmail)).toMatch(/@anonymised\.invalid$/)
      expect(o.customerAddress).toEqual({ street: null, city: null, postalCode: null })
      expect(o.pickupNotes).toBeNull()
      // Bookkeeping data untouched.
      expect(o.totalDkk).toBe(100)
      expect(o.anonymisedAt).toBe(NOW.toISOString())
    }
    // A recent order keeps the whole person, old orders included.
    expect(o3.customerFirstName).toBe('Ana')
    expect(o4.customerFirstName).toBe('Ana')
    // A person with an open order is skipped.
    expect(o5.customerFirstName).toBe('Ana')
    expect(payload.tables.customers.map((c) => c.firstName)).toEqual([ANONYMISED_NAME, 'Bo', ANONYMISED_NAME])
    expect(payload.tables['order-emails'].map((e) => e.to)).toEqual([null, 'recent@example.invalid'])
    // Never deletes anything.
    expect(payload.delete).not.toHaveBeenCalled()
  })

  it('is idempotent: a second run changes nothing', async () => {
    const data = fixture()
    const settings = { customerDataRetentionMonths: 24 }
    await anonymiseInactiveCustomers({ payload: mockPayload(data, settings) as never, now: () => NOW })
    const second = mockPayload(data, settings)
    const result = await anonymiseInactiveCustomers({ payload: second as never, now: () => NOW })
    expect(result).toMatchObject({ people: 0, orders: 0, customers: 0, emailRows: 0 })
    expect(second.update).not.toHaveBeenCalled()
  })
})

describe('customer data retention paging', () => {
  it('reaches eligible people behind a batch of permanently skipped ones', async () => {
    const data = fixture()
    // Batch of 1: the first old orders belong to people who are skipped.
    data.orders = [
      order(1, 'open@example.invalid', '2023-01-01T10:00:00Z', ORDER_STATUS.PAID),
      order(2, 'recent@example.invalid', '2023-02-01T10:00:00Z'),
      order(3, 'recent@example.invalid', '2026-11-01T10:00:00Z'),
      order(4, 'old@example.invalid', '2023-03-01T10:00:00Z'),
    ]
    const payload = mockPayload(data, { customerDataRetentionMonths: 24 })
    const result = await anonymiseInactiveCustomers({ payload: payload as never, now: () => NOW, batchSize: 1 })
    expect(result.orders + result.people).toBeGreaterThan(0)
    // Within a few runs the eligible person is reached.
    for (let i = 0; i < 3; i += 1) {
      await anonymiseInactiveCustomers({ payload: payload as never, now: () => NOW, batchSize: 1 })
    }
    expect(payload.tables.orders[3].customerFirstName).toBe(ANONYMISED_NAME)
    expect(payload.tables.orders[0].customerFirstName).toBe('Ana')
  })
})
