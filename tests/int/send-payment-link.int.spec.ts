import { describe, it, expect, vi } from 'vitest'

import { ORDER_STATUS } from '@/lib/contracts'
import { sendPaymentLink } from '@/lib/orders/send-payment-link'

const order = {
  id: 7,
  orderNumber: 'BH-TEST',
  status: ORDER_STATUS.AWAITING_CONFIRMATION,
  customerEmail: '',
  locale: 'ro',
  lineItems: [{ sku: 'A', productName: 'A', unit: 'piece', unitPriceDkk: 50, quantity: 2, lineTotalDkk: 100 }],
  subtotalDkk: 100,
  shippingCostDkk: 0,
  discountDkk: 0,
  totalDkk: 100,
}

function mockPayload(claimWins: boolean) {
  const calls: Record<string, unknown>[] = []
  return {
    calls,
    findByID: vi.fn(async () => ({ ...order, customerEmail: 'a@example.invalid' })),
    create: vi.fn(async () => ({})),
    update: vi.fn(async (args: Record<string, unknown>) => {
      calls.push(args)
      if (args.where) {
        // conditional updates: the claim and the release
        return { docs: claimWins ? [{ ...order, status: ORDER_STATUS.AWAITING_PAYMENT }] : [] }
      }
      return { ...order, ...(args.data as object) }
    }),
  }
}

const gateway = (fail = false) => ({
  createPaymentLink: vi.fn(async () => {
    if (fail) throw new Error('Frisbii createPaymentLink failed (500)')
    return { paymentLinkUrl: 'https://pay.example/x', paymentReference: 'cs_1' }
  }),
  cancelPaymentSession: vi.fn(),
  handleWebhook: vi.fn(),
  getCharge: vi.fn(),
})

describe('sendPaymentLink claim (audit item 4)', () => {
  it('claims the order with a status-guarded update before calling the gateway', async () => {
    const payload = mockPayload(true)
    const gw = gateway()
    const result = await sendPaymentLink(7, { payload: payload as never, gateway: gw as never })
    expect(result.ok).toBe(true)
    const claim = payload.calls[0] as { where: { status: { equals: string } }; data: Record<string, unknown> }
    expect(claim.where.status.equals).toBe(ORDER_STATUS.AWAITING_CONFIRMATION)
    expect(claim.data.status).toBe(ORDER_STATUS.AWAITING_PAYMENT)
    expect(claim.data.paymentAmountDkk).toBe(100)
    expect(gw.createPaymentLink).toHaveBeenCalledTimes(1)
  })

  it('answers 409 and never calls the gateway when another request won the claim', async () => {
    const payload = mockPayload(false)
    const gw = gateway()
    const result = await sendPaymentLink(7, { payload: payload as never, gateway: gw as never })
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(gw.createPaymentLink).not.toHaveBeenCalled()
  })

  it('releases the claim and answers 502 when the gateway fails', async () => {
    const payload = mockPayload(true)
    const gw = gateway(true)
    const result = await sendPaymentLink(7, { payload: payload as never, gateway: gw as never })
    expect(result).toMatchObject({ ok: false, status: 502 })
    const release = payload.calls[1] as { data: { status: string } }
    expect(release.data.status).toBe(ORDER_STATUS.AWAITING_CONFIRMATION)
  })
})
