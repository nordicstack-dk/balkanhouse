import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The route's collaborators: a mocked Payload (payment-events lookups/writes)
// and a mocked applyPaymentWebhook. The real Frisbii gateway verifies the
// signature, so these tests exercise the actual signature check.
const paymentEvents: { eventId: string }[] = []
const payloadMock = {
  find: vi.fn(async (args: { where: { eventId: { in: string[] } } }) => ({
    docs: paymentEvents.filter((row) => args.where.eventId.in.includes(row.eventId)),
  })),
  create: vi.fn(async (args: { data: { eventId: string } }) => {
    paymentEvents.push({ eventId: args.data.eventId })
    return args.data
  }),
}
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => payloadMock }))

const applyMock = vi.fn(async () => ({ applied: true, orderId: 42 }))
vi.mock('@/lib/orders/apply-payment-webhook', () => ({
  applyPaymentWebhook: (...args: unknown[]) => applyMock(...(args as [])),
}))

const { POST } = await import('@/app/api/webhooks/flatpay/route')

const secret = 'whsec_route_test'
const sign = (timestamp: string, id: string) =>
  createHmac('sha256', secret).update(`${timestamp}${id}`).digest('hex')

function post(body: string) {
  return POST(
    new Request('http://localhost/api/webhooks/flatpay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }),
  )
}

function signedEvent(overrides: Record<string, unknown> = {}) {
  const timestamp = new Date().toISOString()
  const id = (overrides.id as string | undefined) ?? 'wh_route_1'
  return {
    id,
    timestamp,
    signature: sign(timestamp, id),
    event_id: 'ev_route_1',
    event_type: 'invoice_settled',
    invoice: '42',
    ...overrides,
  }
}

let previousSecret: string | undefined
beforeEach(() => {
  previousSecret = process.env.FLATPAY_WEBHOOK_SECRET
  process.env.FLATPAY_WEBHOOK_SECRET = secret
  paymentEvents.length = 0
  applyMock.mockClear()
  payloadMock.find.mockClear()
  payloadMock.create.mockClear()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  process.env.FLATPAY_WEBHOOK_SECRET = previousSecret
  vi.restoreAllMocks()
})

describe('Frisbii webhook route: malformed bodies (security review INPUT-8)', () => {
  it('answers 400, not 500, for a JSON null / array / scalar body', async () => {
    for (const body of ['null', '[]', '5', '"text"', 'true']) {
      const res = await post(body)
      expect(res.status, body).toBe(400)
    }
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('answers 400 for a validly signed event with a non-string field', async () => {
    const res = await post(JSON.stringify(signedEvent({ event_type: 5 })))
    expect(res.status).toBe(400)
    const res2 = await post(JSON.stringify(signedEvent({ invoice: { $ne: null } })))
    expect(res2.status).toBe(400)
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('still answers 401 for an unsigned or forged body, whatever its field types', async () => {
    const forged = { ...signedEvent(), signature: 'forged' }
    expect((await post(JSON.stringify(forged))).status).toBe(401)
    expect((await post(JSON.stringify({ event_type: 5 }))).status).toBe(401)
    expect((await post(JSON.stringify({ ...signedEvent(), id: 7 }))).status).toBe(401)
    expect((await post(JSON.stringify({ ...signedEvent(), signature: { a: 1 } }))).status).toBe(
      401,
    )
    expect(applyMock).not.toHaveBeenCalled()
  })
})

describe('Frisbii webhook route: dedupe on the signed id (security review AUTHZ-9)', () => {
  it('processes a delivery once, keyed by the signed webhook id', async () => {
    const event = signedEvent()
    const first = await (await post(JSON.stringify(event))).json()
    expect(first).toMatchObject({ ok: true, applied: true })
    expect(paymentEvents).toEqual([{ eventId: 'wh_route_1' }])

    const again = await (await post(JSON.stringify(event))).json()
    expect(again).toMatchObject({ applied: false, reason: 'duplicate_event' })
    expect(applyMock).toHaveBeenCalledTimes(1)
  })

  it('treats a replay with a fresh, unsigned event_id as a duplicate', async () => {
    const event = signedEvent()
    await post(JSON.stringify(event))
    const replay = await (
      await post(JSON.stringify({ ...event, event_id: 'ev_fresh', invoice: '43' }))
    ).json()
    expect(replay).toMatchObject({ applied: false, reason: 'duplicate_event' })
    expect(applyMock).toHaveBeenCalledTimes(1)
  })

  it('still skips an event recorded under its event_id before this change', async () => {
    paymentEvents.push({ eventId: 'ev_legacy' })
    const res = await (
      await post(JSON.stringify(signedEvent({ id: 'wh_new', event_id: 'ev_legacy' })))
    ).json()
    expect(res).toMatchObject({ reason: 'duplicate_event' })
    expect(applyMock).not.toHaveBeenCalled()
  })

  it('processes two different webhooks separately', async () => {
    await post(JSON.stringify(signedEvent({ id: 'wh_a', event_id: 'ev_a' })))
    await post(JSON.stringify(signedEvent({ id: 'wh_b', event_id: 'ev_b' })))
    expect(applyMock).toHaveBeenCalledTimes(2)
    expect(paymentEvents.map((row) => row.eventId)).toEqual(['wh_a', 'wh_b'])
  })
})
