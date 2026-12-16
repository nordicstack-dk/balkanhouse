import { describe, it, expect, vi } from 'vitest'

import { businessInfoFromSettings, legalLine } from '@/lib/business-info'
import { orderReceivedEmail } from '@/lib/email/templates/order-emails'
import { createOrder } from '@/lib/orders/create-order'

describe('Settings business details render only when filled in (items 26, 28)', () => {
  it('drops empty values and builds the address', () => {
    expect(businessInfoFromSettings({ legalName: '  ', city: '', cvr: null } as never)).toEqual({
      legalName: undefined,
      address: undefined,
      cvr: undefined,
      pickupAddress: undefined,
      pickupHours: undefined,
      deliveryPriceDkk: undefined,
    })
    const info = businessInfoFromSettings({
      legalName: 'Shop ApS',
      addressLine: 'Gade 1',
      postalCode: '2100',
      city: 'København Ø',
      cvr: '12345678',
    } as never)
    expect(legalLine(info)).toBe('Shop ApS · Gade 1, 2100 København Ø · CVR 12345678')
    expect(legalLine(businessInfoFromSettings({} as never))).toBeNull()
  })

  it('adds the legal line and pickup details to an email only when set', () => {
    const order = {
      id: 1,
      orderNumber: 'BH-1',
      customerFirstName: 'Ana',
      customerLastName: 'Pop',
      customerEmail: 'a@example.invalid',
      locale: 'en',
      shippingMethod: 'pickup',
      lineItems: [{ sku: 'A', productName: 'A', unit: 'piece', unitPriceDkk: 10, quantity: 1, lineTotalDkk: 10 }],
      subtotalDkk: 10,
      shippingCostDkk: 0,
      discountDkk: 0,
      totalDkk: 10,
    } as never
    const bare = orderReceivedEmail(order).html
    expect(bare).not.toMatch(/CVR|Pickup address/)
    const full = orderReceivedEmail(order, {
      legalName: 'Shop ApS',
      cvr: '12345678',
      pickupAddress: 'Gade 1',
      pickupHours: 'Mon–Fri 10–18',
    }).html
    expect(full).toMatch(/Shop ApS · CVR 12345678/)
    expect(full).toMatch(/Pickup address:<\/strong> Gade 1/)
    expect(full).toMatch(/Pickup hours:<\/strong> Mon–Fri 10–18/)
  })
})

describe('delivery price from Settings (item 28)', () => {
  const customer = {
    firstName: 'Ana',
    lastName: 'Pop',
    email: 'ana@example.invalid',
    phone: '1',
    privacyConsent: true,
  }
  const product = { id: 1, sku: 'S', title: 'T', unit: 'piece', priceDkk: 25, stockStatus: 'in' }

  function payload(deliveryPriceDkk: number | null) {
    return {
      find: vi.fn(async (a: { collection: string }) => ({ docs: a.collection === 'products' ? [product] : [] })),
      findGlobal: vi.fn(async () => ({ deliveryPriceDkk })),
      create: vi.fn(async (a: { collection: string; data: Record<string, unknown> }) =>
        a.collection === 'orders' ? { id: 5, ...a.data } : { id: 9 },
      ),
      update: vi.fn(),
    }
  }

  it('adds the configured price to delivery orders only', async () => {
    const deps = (p: ReturnType<typeof payload>) => ({ payload: p as never, getPromotions: async () => [] })
    const items = [{ productId: 1, quantity: 2 }] as never
    const address = { street: 'Gade 1', city: 'K', postalCode: '2100' }

    const delivery = await createOrder(
      { customer: { ...customer, shippingMethod: 'delivery', address } as never, items },
      deps(payload(39)),
    )
    expect(delivery).toMatchObject({ ok: true, totalDkk: 89 })

    const pickup = await createOrder(
      { customer: { ...customer, shippingMethod: 'pickup' } as never, items },
      deps(payload(39)),
    )
    expect(pickup).toMatchObject({ ok: true, totalDkk: 50 })

    const unset = await createOrder(
      { customer: { ...customer, shippingMethod: 'delivery', address } as never, items },
      deps(payload(null)),
    )
    expect(unset).toMatchObject({ ok: true, totalDkk: 50 })
  })
})
