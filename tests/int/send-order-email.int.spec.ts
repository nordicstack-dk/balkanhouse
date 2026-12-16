import { describe, it, expect, vi } from 'vitest'

import { EMAIL_STATUS } from '@/lib/contracts'
import {
  resetReplyToCacheForTests,
  sendOrderReceived,
  sendPaymentConfirmed,
} from '@/lib/email/send-order-email'

const order = {
  id: 3,
  orderNumber: 'BH-TEST-3',
  customerEmail: 'customer@example.invalid',
  customerFirstName: 'Ana',
  customerLastName: 'Pop',
  locale: 'en',
  shippingMethod: 'pickup',
  lineItems: [{ sku: 'A', productName: 'A', unit: 'piece', unitPriceDkk: 10, quantity: 1, lineTotalDkk: 10 }],
  subtotalDkk: 10,
  shippingCostDkk: 0,
  discountDkk: 0,
  totalDkk: 10,
} as never

function mockPayload(settingsEmail: string | null = 'shop@example.invalid') {
  return {
    create: vi.fn(async (_args: { collection: string; data: Record<string, unknown> }) => ({})),
    findGlobal: vi.fn(async () => ({ email: settingsEmail })),
  }
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

describe('order email failures are recorded (audit item 19)', () => {
  it('writes a failed row when Resend is not configured', async () => {
    const payload = mockPayload()
    const result = await withEnv({ RESEND_API_KEY: undefined }, () =>
      sendOrderReceived(order, { payload: payload as never }),
    )
    expect(result).toEqual({ ok: false, error: 'not_configured' })
    const row = payload.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(row.data.status).toBe(EMAIL_STATUS.FAILED)
    expect(row.data.lastError).toBe('not_configured')
    expect(row.data.emailType).toBe('order_received')
  })

  it('writes a failed row when the order has no email address', async () => {
    const payload = mockPayload()
    const result = await sendPaymentConfirmed({ ...(order as object), customerEmail: '' } as never, {
      payload: payload as never,
    })
    expect(result).toEqual({ ok: false, error: 'missing_email' })
    const row = payload.create.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(row.data.status).toBe(EMAIL_STATUS.FAILED)
    expect(row.data.lastError).toBe('missing_email')
  })

  it('writes a failed row when Resend rejects, and a sent row with reply-to on success', async () => {
    const realFetch = globalThis.fetch
    const bodies: Record<string, unknown>[] = []
    let reject = true
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'))
      return reject
        ? new Response(JSON.stringify({ name: 'validation_error', message: 'bad from', statusCode: 422 }), {
            status: 422,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(JSON.stringify({ id: 're_123' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
    }) as typeof fetch
    const logs: string[] = []
    const realLog = console.log
    const realError = console.error
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '))
    console.error = (...a: unknown[]) => logs.push(a.map(String).join(' '))
    try {
      await withEnv({ RESEND_API_KEY: 're_test_key', RESEND_REPLY_TO: undefined }, async () => {
        resetReplyToCacheForTests()
        const failedPayload = mockPayload()
        const failed = await sendOrderReceived(order, { payload: failedPayload as never })
        expect(failed.ok).toBe(false)
        const failedRow = failedPayload.create.mock.calls[0][0] as { data: Record<string, unknown> }
        expect(failedRow.data.status).toBe(EMAIL_STATUS.FAILED)

        reject = false
        const okPayload = mockPayload()
        const sent = await sendOrderReceived(order, { payload: okPayload as never })
        expect(sent).toEqual({ ok: true, id: 're_123' })
        const sentRow = okPayload.create.mock.calls[0][0] as { data: Record<string, unknown> }
        expect(sentRow.data.status).toBe(EMAIL_STATUS.SENT)
      })
    } finally {
      globalThis.fetch = realFetch
      console.log = realLog
      console.error = realError
    }
    const last = bodies[bodies.length - 1]
    expect(last.reply_to).toEqual('shop@example.invalid')
    // The address is masked in every log line.
    expect(logs.some((l) => l.includes('customer@example.invalid'))).toBe(false)
    expect(logs.some((l) => l.includes('c***@example.invalid'))).toBe(true)
  })
})
