import { describe, it, expect, vi } from 'vitest'

import { deliveryCostDkk } from '@/lib/business-info'
import { paymentConfirmedEmail, paymentLinkEmail } from '@/lib/email/templates/order-emails'
import { createOrder } from '@/lib/orders/create-order'
import { paymentLinkExpiresAt } from '@/lib/orders/payment-link-expiry'
import { includedVatDkk } from '@/lib/pricing'

const order = {
  id: 1,
  orderNumber: 'BH-1',
  customerFirstName: 'Ana',
  customerLastName: 'Pop',
  customerEmail: 'a@example.invalid',
  locale: 'en',
  shippingMethod: 'pickup',
  lineItems: [{ sku: 'A', productName: 'A', unit: 'piece', unitPriceDkk: 99.95, quantity: 1, lineTotalDkk: 99.95 }],
  subtotalDkk: 99.95,
  shippingCostDkk: 0,
  discountDkk: 0,
  totalDkk: 99.95,
  paidAt: '2026-12-16T11:00:00.000Z',
  paymentLinkSentAt: '2026-12-16T11:00:00.000Z',
}

describe('VAT included in prices (audit item 28)', () => {
  it('is one fifth of the total, rounded to the øre', () => {
    expect(includedVatDkk(125)).toBe(25)
    expect(includedVatDkk(99.95)).toBe(19.99)
    expect(includedVatDkk(0.03)).toBe(0.01)
    expect(includedVatDkk(0)).toBe(0)
  })

  it('appears on the paid email with the seller when Settings has one', () => {
    const bare = paymentConfirmedEmail(order as never).html
    expect(bare).toMatch(/of which VAT \(25 %\): 19,99/)
    expect(bare).toMatch(/Paid on:/)
    expect(bare).not.toMatch(/Seller:/)
    const full = paymentConfirmedEmail(order as never, { legalName: 'Shop ApS', cvr: '12345678' }).html
    expect(full).toMatch(/Seller: Shop ApS, CVR 12345678/)
  })
})

describe('payment link expiry (audit item 28)', () => {
  it('uses the same expiry as the cron and says when in the email', () => {
    const previous = process.env.PAYMENT_LINK_EXPIRY_HOURS
    process.env.PAYMENT_LINK_EXPIRY_HOURS = '48'
    try {
      expect(paymentLinkExpiresAt('2026-12-16T11:00:00.000Z').toISOString()).toBe('2026-12-18T11:00:00.000Z')
      const html = paymentLinkEmail(order as never, 'https://pay.example/x').html
      // 11:00 UTC is 12:00 in Copenhagen.
      expect(html).toMatch(/The payment link is valid until 18 December 2026 at 12:00/)
    } finally {
      if (previous === undefined) delete process.env.PAYMENT_LINK_EXPIRY_HOURS
      else process.env.PAYMENT_LINK_EXPIRY_HOURS = previous
    }
  })
})

describe('shipping and discount on order emails', () => {
  const html = (overrides: Record<string, unknown>) =>
    paymentLinkEmail({ ...order, ...overrides } as never, 'https://pay.example/x').html
  // Tags out, whitespace collapsed, so a label and its amount read as one line.
  const text = (overrides: Record<string, unknown>) =>
    html(overrides).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

  it('lists the delivery cost between the lines and the total', () => {
    const body = text({ shippingMethod: 'delivery', shippingCostDkk: 50, totalDkk: 149.95 })
    expect(body).toMatch(/Subtotal 99,95\skr\. Delivery 50,00\skr\. Order total \(incl\. VAT\) 149,95\skr\./)
  })

  it('says a delivery is free rather than hiding the row', () => {
    const body = text({ shippingMethod: 'delivery' })
    expect(body).toMatch(/Subtotal 99,95\skr\. Delivery Free Order total/)
  })

  it('lists a discount as a deduction', () => {
    const body = text({ discountDkk: 9.95, totalDkk: 90 })
    expect(body).toMatch(/Subtotal 99,95\skr\. Discount −9,95\skr\. Order total \(incl\. VAT\) 90,00\skr\./)
    expect(body).not.toMatch(/Delivery/)
  })

  it('keeps a plain pickup order to the total alone', () => {
    const body = text({})
    expect(body).not.toMatch(/Subtotal|Delivery|Discount/)
    expect(body).toMatch(/Order total \(incl\. VAT\) 99,95\skr\./)
  })

  it('uses the language of the order', () => {
    const delivery = { shippingMethod: 'delivery', shippingCostDkk: 50, totalDkk: 149.95 }
    expect(text({ ...delivery, locale: 'ro' })).toMatch(/Subtotal 99,95\skr\. Livrare 50,00\skr\./)
    expect(text({ ...delivery, locale: 'da' })).toMatch(/Subtotal 99,95\skr\. Levering 50,00\skr\./)
  })
})

describe('free delivery threshold (audit item 28)', () => {
  it('applies only when both a price and a threshold are set', () => {
    expect(deliveryCostDkk({ deliveryPriceDkk: 39 }, 500, true)).toBe(39)
    expect(deliveryCostDkk({ deliveryPriceDkk: 39, freeDeliveryAboveDkk: 400 }, 500, true)).toBe(0)
    expect(deliveryCostDkk({ deliveryPriceDkk: 39, freeDeliveryAboveDkk: 400 }, 399.99, true)).toBe(39)
    expect(deliveryCostDkk({ freeDeliveryAboveDkk: 400 }, 500, true)).toBe(0)
    expect(deliveryCostDkk({ deliveryPriceDkk: 39 }, 10, false)).toBe(0)
  })

  it('is honoured by createOrder', async () => {
    const product = { id: 1, sku: 'S', title: 'T', unit: 'piece', priceDkk: 250, stockStatus: 'in' }
    const payload = {
      find: vi.fn(async (a: { collection: string }) => ({ docs: a.collection === 'products' ? [product] : [] })),
      findGlobal: vi.fn(async () => ({ deliveryPriceDkk: 39, freeDeliveryAboveDkk: 400 })),
      create: vi.fn(async (a: { collection: string; data: Record<string, unknown> }) =>
        a.collection === 'orders' ? { id: 5, ...a.data } : { id: 9 },
      ),
      update: vi.fn(),
    }
    const customer = {
      firstName: 'Ana',
      lastName: 'Pop',
      email: 'ana@example.invalid',
      phone: '1',
      privacyConsent: true,
      shippingMethod: 'delivery',
      address: { street: 'Gade 1', city: 'K', postalCode: '2100' },
    }
    const deps = { payload: payload as never, getPromotions: async () => [] }
    expect(await createOrder({ customer: customer as never, items: [{ productId: 1, quantity: 1 }] as never }, deps)).toMatchObject({ totalDkk: 289 })
    expect(await createOrder({ customer: customer as never, items: [{ productId: 1, quantity: 2 }] as never }, deps)).toMatchObject({ totalDkk: 500 })
  })
})
