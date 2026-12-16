import { describe, it, expect, vi } from 'vitest'

import { ORDER_STATUS } from '@/lib/contracts'
import { applyPaymentWebhook, expectedChargeMinor } from '@/lib/orders/apply-payment-webhook'
import type { ChargeInfo, PaymentWebhookResult } from '@/lib/payment/types'

type FakeOrder = {
  id: number
  status: string
  paymentReference?: string | null
  totalDkk?: number
  paymentAmountDkk?: number | null
  paymentAlert?: string | null
}

/**
 * Minimal Payload stub. findByID resolves the order by numeric id (the canonical
 * webhook lookup); update() is the conditional (where-based) bulk update whose
 * matched-row count decides idempotency.
 */
function mockPayload(order: FakeOrder | null, updateDocs: FakeOrder[] = []) {
  return {
    findByID: vi.fn(async () => {
      if (!order) throw new Error('not found')
      return order
    }),
    find: vi.fn(async () => ({ docs: order ? [order] : [] })),
    update: vi.fn(async (_args: Record<string, unknown>) => ({ docs: updateDocs, errors: [] })),
  }
}

const settled: ChargeInfo = { state: 'settled', amountMinor: 10000, currency: 'DKK' }
const cancelledCharge: ChargeInfo = { state: 'cancelled', amountMinor: 10000, currency: 'DKK' }
const failedCharge: ChargeInfo = { state: 'failed', amountMinor: 10000, currency: 'DKK' }

const paidResult = (orderId: string): PaymentWebhookResult => ({
  orderId,
  paymentReference: 'sess_1',
  status: 'paid',
  sessionId: 'sess_1',
  eventType: 'invoice_settled',
})

const cancelResult = (orderId: string, sessionId = 'sess_1'): PaymentWebhookResult => ({
  orderId,
  paymentReference: sessionId,
  status: 'cancelled',
  sessionId,
  eventType: 'invoice_cancelled',
})

const awaiting = (extra: Partial<FakeOrder> = {}): FakeOrder => ({
  id: 5,
  status: ORDER_STATUS.AWAITING_PAYMENT,
  paymentReference: 'sess_1',
  totalDkk: 100,
  ...extra,
})

function updateArgs(payload: ReturnType<typeof mockPayload>, n = 0) {
  return payload.update.mock.calls[n][0] as unknown as {
    where?: { status: { equals: string } }
    data: Record<string, unknown>
  }
}

describe('applyPaymentWebhook', () => {
  it('returns order_not_found when the order does not exist', async () => {
    const payload = mockPayload(null)
    const outcome = await applyPaymentWebhook(payload as never, paidResult('999'), {
      charge: settled,
    })
    expect(outcome).toEqual({ applied: false, reason: 'order_not_found' })
  })

  it('marks an awaiting_payment order paid with a status-guarded conditional update', async () => {
    const order = awaiting()
    const payload = mockPayload(order, [{ ...order, status: ORDER_STATUS.PAID }])
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: settled,
    })

    expect(outcome).toEqual({ applied: true, orderId: 5 })
    const call = updateArgs(payload)
    expect(call.where?.status.equals).toBe(ORDER_STATUS.AWAITING_PAYMENT)
    expect(call.data.status).toBe(ORDER_STATUS.PAID)
    expect(call.data.paymentAlert).toBeUndefined()
  })

  it('confirms a paid event with the gateway when the caller passes no charge', async () => {
    const order = awaiting()
    const payload = mockPayload(order, [{ ...order, status: ORDER_STATUS.PAID }])
    const getCharge = vi.fn(async (_handle: string) => settled)
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), { getCharge })
    expect(outcome).toEqual({ applied: true, orderId: 5 })
    expect(getCharge.mock.calls[0][0]).toBe('5')
  })

  it('ignores a paid event the gateway does not confirm (forged or replayed)', async () => {
    const payload = mockPayload(awaiting())
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: failedCharge,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'charge_not_paid' })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('propagates a gateway error so the webhook is retried', async () => {
    const payload = mockPayload(awaiting())
    const getCharge = vi.fn(async () => {
      throw new Error('Frisbii getCharge failed (503)')
    })
    await expect(
      applyPaymentWebhook(payload as never, paidResult('5'), { getCharge }),
    ).rejects.toThrow('503')
  })

  it('flags, but still applies, a payment whose amount differs from the order', async () => {
    const order = awaiting({ totalDkk: 120 })
    const payload = mockPayload(order, [{ ...order, status: ORDER_STATUS.PAID }])
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: settled, // 100.00 kr charged, 120.00 kr expected
    })
    expect(outcome).toEqual({ applied: true, orderId: 5 })
    expect(String(updateArgs(payload).data.paymentAlert)).toMatch(/100\.00 kr.*120\.00 kr/)
  })

  it('compares against the amount sent with the link when recorded', () => {
    expect(expectedChargeMinor({ totalDkk: 120, paymentAmountDkk: 100 })).toBe(10000)
    expect(expectedChargeMinor({ totalDkk: 1.005, paymentAmountDkk: null })).toBe(101)
  })

  it('is idempotent under a concurrent apply (zero rows matched)', async () => {
    const payload = mockPayload(awaiting(), []) // the other apply already transitioned the row
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: settled,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'already_applied' })
  })

  it('does not re-apply when the order is already paid', async () => {
    const payload = mockPayload({ id: 5, status: ORDER_STATUS.PAID, paymentReference: 'sess_1' })
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: settled,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'already_in_status' })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('flags a payment that arrives for a cancelled order instead of dropping it', async () => {
    const order = { id: 5, status: ORDER_STATUS.CANCELLED, paymentReference: null, totalDkk: 100 }
    const payload = mockPayload(order)
    const outcome = await applyPaymentWebhook(payload as never, paidResult('5'), {
      charge: settled,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'paid_for_inactive_order' })
    const call = updateArgs(payload)
    expect(call.data.status).toBeUndefined()
    expect(String(call.data.paymentAlert)).toMatch(/cancelled/)
  })

  it('does not flag the same late payment twice', async () => {
    const payload = mockPayload({
      id: 5,
      status: ORDER_STATUS.CANCELLED,
      totalDkk: 100,
      paymentAlert:
        '2026-12-16 10:00 UTC: Payment settled at Frisbii (100.00 kr) while the order is "cancelled". Refund it in Frisbii or reinstate the order.',
    })
    await applyPaymentWebhook(payload as never, paidResult('5'), { charge: settled })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('treats a failed charge attempt as no change (the customer may retry)', async () => {
    const payload = mockPayload(awaiting())
    const getCharge = vi.fn(async () => failedCharge)
    const outcome = await applyPaymentWebhook(
      payload as never,
      { ...cancelResult('5'), status: 'pending', eventType: 'invoice_failed' },
      { getCharge },
    )
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'no_status_change' })
    expect(getCharge).not.toHaveBeenCalled()
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('cancels an awaiting_payment order when the gateway confirms the cancellation', async () => {
    const order = awaiting()
    const payload = mockPayload(order, [{ ...order, status: ORDER_STATUS.CANCELLED }])
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5'), {
      charge: cancelledCharge,
    })
    expect(outcome).toEqual({ applied: true, orderId: 5 })
    expect(updateArgs(payload).where?.status.equals).toBe(ORDER_STATUS.AWAITING_PAYMENT)
  })

  it('ignores a cancel event the gateway does not confirm', async () => {
    const payload = mockPayload(awaiting())
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5'), {
      charge: failedCharge,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'charge_not_cancelled' })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('applies paid when a late cancel event arrives for a charge that is in fact paid', async () => {
    const order = awaiting()
    const payload = mockPayload(order, [{ ...order, status: ORDER_STATUS.PAID }])
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5'), {
      charge: settled,
    })
    expect(outcome).toEqual({ applied: true, orderId: 5 })
    expect(updateArgs(payload).data.status).toBe(ORDER_STATUS.PAID)
  })

  it('refuses a cancel event from an older payment session', async () => {
    const payload = mockPayload(awaiting({ paymentReference: 'sess_new' }))
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5', 'sess_old'), {
      charge: cancelledCharge,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'reference_mismatch' })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('protects a paid order from a cancel webhook', async () => {
    const payload = mockPayload({ id: 5, status: ORDER_STATUS.PAID, paymentReference: 'sess_1' })
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5'), {
      charge: cancelledCharge,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'paid_order_protected' })
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('protects a shipped order from a cancel webhook', async () => {
    const payload = mockPayload({ id: 5, status: ORDER_STATUS.SHIPPED, paymentReference: 'sess_1' })
    const outcome = await applyPaymentWebhook(payload as never, cancelResult('5'), {
      charge: cancelledCharge,
    })
    expect(outcome).toEqual({ applied: false, orderId: 5, reason: 'shipped_order_protected' })
    expect(payload.update).not.toHaveBeenCalled()
  })
})
