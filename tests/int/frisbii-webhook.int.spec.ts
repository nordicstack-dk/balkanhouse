import { createHmac } from 'node:crypto'
import { describe, it, expect } from 'vitest'

import {
  dkkToMinorUnits,
  FrisbiiPaymentGateway,
  isWebhookTooOld,
  resolveWebhookStatus,
} from '@/lib/payment/frisbii'
import { InvalidWebhookPayloadError } from '@/lib/payment/types'

describe('resolveWebhookStatus (audit item 1)', () => {
  it('maps only authorised and settled invoices to paid', () => {
    expect(resolveWebhookStatus('invoice_authorized')).toBe('paid')
    expect(resolveWebhookStatus('invoice_settled')).toBe('paid')
    expect(resolveWebhookStatus('INVOICE_SETTLED')).toBe('paid')
  })

  it('maps only invoice_cancelled to cancelled', () => {
    expect(resolveWebhookStatus('invoice_cancelled')).toBe('cancelled')
  })

  it('does not cancel on a failed card attempt, which the customer can retry', () => {
    expect(resolveWebhookStatus('invoice_failed')).toBe('pending')
  })

  it('leaves refunds and unrelated events alone', () => {
    expect(resolveWebhookStatus('invoice_refund')).toBe('pending')
    expect(resolveWebhookStatus('invoice_refund_failed')).toBe('pending')
    expect(resolveWebhookStatus('customer_payment_method_added')).toBe('pending')
    expect(resolveWebhookStatus('')).toBe('pending')
  })
})

describe('isWebhookTooOld (audit item 16)', () => {
  const now = new Date('2026-12-16T12:00:00Z')

  it('accepts retries inside the 3-day window', () => {
    expect(isWebhookTooOld('2026-12-13T12:30:00.000+00:00', now)).toBe(false)
    expect(isWebhookTooOld('2026-12-16T11:55:00Z', now)).toBe(false)
  })

  it('rejects events older than the retry window plus margin', () => {
    expect(isWebhookTooOld('2026-12-11T12:00:00Z', now)).toBe(true)
  })

  it('does not reject when the timestamp is missing or unreadable', () => {
    expect(isWebhookTooOld(undefined, now)).toBe(false)
    expect(isWebhookTooOld('not a date', now)).toBe(false)
  })
})

describe('dkkToMinorUnits', () => {
  it('converts without float drift', () => {
    expect(dkkToMinorUnits(1.005)).toBe(101)
    expect(dkkToMinorUnits(98.2)).toBe(9820)
    expect(dkkToMinorUnits(0.1 + 0.2)).toBe(30)
  })
})

describe('FrisbiiPaymentGateway.handleWebhook', () => {
  const secret = 'whsec_test'
  const sign = (timestamp: string, id: string) =>
    createHmac('sha256', secret).update(`${timestamp}${id}`).digest('hex')

  it('verifies the signature and returns event id, timestamp and mapped status', async () => {
    const previous = process.env.FLATPAY_WEBHOOK_SECRET
    process.env.FLATPAY_WEBHOOK_SECRET = secret
    try {
      const gateway = new FrisbiiPaymentGateway('https://example.invalid', 'https://example.invalid')
      const timestamp = '2026-12-16T12:00:00.000+00:00'
      const result = await gateway.handleWebhook(
        {
          id: 'wh_1',
          event_id: 'ev_1',
          timestamp,
          signature: sign(timestamp, 'wh_1'),
          event_type: 'invoice_failed',
          invoice: '42',
        },
        {},
      )
      expect(result).toMatchObject({
        orderId: '42',
        status: 'pending',
        eventId: 'ev_1',
        eventTimestamp: timestamp,
      })

      await expect(
        gateway.handleWebhook(
          { id: 'wh_1', timestamp, signature: 'forged', event_type: 'invoice_settled' },
          {},
        ),
      ).rejects.toThrow('signature')
    } finally {
      process.env.FLATPAY_WEBHOOK_SECRET = previous
    }
  })
})

describe('FrisbiiPaymentGateway.handleWebhook input hardening (security review AUTHZ-9, INPUT-7, INPUT-8)', () => {
  const secret = 'whsec_test'
  const sign = (timestamp: string, id: string) =>
    createHmac('sha256', secret).update(`${timestamp}${id}`).digest('hex')
  const gateway = () =>
    new FrisbiiPaymentGateway('https://example.invalid', 'https://example.invalid')
  const env = process.env as Record<string, string | undefined>

  it('returns the signed webhook id as webhookId, separately from the unsigned event_id', async () => {
    const previous = env.FLATPAY_WEBHOOK_SECRET
    env.FLATPAY_WEBHOOK_SECRET = secret
    try {
      const timestamp = '2026-12-16T12:00:00.000+00:00'
      const result = await gateway().handleWebhook(
        { id: 'wh_9', event_id: 'ev_9', timestamp, signature: sign(timestamp, 'wh_9') },
        {},
      )
      expect(result).toMatchObject({ webhookId: 'wh_9', eventId: 'ev_9' })
    } finally {
      env.FLATPAY_WEBHOOK_SECRET = previous
    }
  })

  it('rejects a non-object body as malformed', async () => {
    for (const body of [null, [], 5, 'x']) {
      await expect(gateway().handleWebhook(body, {})).rejects.toBeInstanceOf(
        InvalidWebhookPayloadError,
      )
    }
  })

  it('rejects a signed event with a non-string field as malformed, not with a TypeError', async () => {
    const previous = env.FLATPAY_WEBHOOK_SECRET
    env.FLATPAY_WEBHOOK_SECRET = secret
    try {
      const timestamp = '2026-12-16T12:00:00.000+00:00'
      await expect(
        gateway().handleWebhook(
          { id: 'wh_1', timestamp, signature: sign(timestamp, 'wh_1'), event_type: 5 },
          {},
        ),
      ).rejects.toBeInstanceOf(InvalidWebhookPayloadError)
    } finally {
      env.FLATPAY_WEBHOOK_SECRET = previous
    }
  })

  it('refuses every webhook in production when the secret is unset', async () => {
    const previousSecret = env.FLATPAY_WEBHOOK_SECRET
    const previousNodeEnv = env.NODE_ENV
    delete env.FLATPAY_WEBHOOK_SECRET
    env.NODE_ENV = 'production'
    try {
      await expect(
        gateway().handleWebhook({ id: 'wh_1', event_type: 'invoice_settled', invoice: '1' }, {}),
      ).rejects.toThrow('FLATPAY_WEBHOOK_SECRET is not configured')
    } finally {
      env.FLATPAY_WEBHOOK_SECRET = previousSecret
      env.NODE_ENV = previousNodeEnv
    }
  })
})
