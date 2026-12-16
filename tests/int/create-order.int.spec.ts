import { describe, it, expect, vi } from 'vitest'

import { createOrder } from '@/lib/orders/create-order'
import { customerFillInUpdate, validateCheckoutInput } from '@/lib/orders/checkout-input'

const customer = {
  firstName: 'Ana',
  lastName: 'Pop',
  email: 'Ana@Example.invalid',
  phone: '+45 11 22 33 44',
  shippingMethod: 'pickup',
  privacyConsent: true,
  newsletterOptIn: false,
}

const product = {
  id: 1,
  sku: 'SKU-1',
  title: 'Catalogue title',
  unit: 'piece',
  priceDkk: 25,
  stockStatus: 'in',
}

function mockPayload(existingCustomer: Record<string, unknown> | null = null) {
  return {
    find: vi.fn(async (args: { collection: string }) => {
      if (args.collection === 'products') return { docs: [product] }
      if (args.collection === 'customers') return { docs: existingCustomer ? [existingCustomer] : [] }
      return { docs: [] }
    }),
    create: vi.fn(async (args: { collection: string; data: Record<string, unknown> }) => {
      if (args.collection === 'customers') return { id: 99 }
      if (args.collection === 'orders') return { id: 10, ...args.data }
      return {}
    }),
    update: vi.fn(async () => ({})),
  }
}

const deps = (payload: ReturnType<typeof mockPayload>) => ({
  payload: payload as never,
  getPromotions: async () => [],
})

describe('validateCheckoutInput (audit item 12)', () => {
  const item = { productId: 1, quantity: 2 }

  it('accepts a normal order and normalises it', () => {
    const result = validateCheckoutInput(customer, [item])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.email).toBe('ana@example.invalid')
      expect(result.value.items).toEqual([{ productId: 1, quantity: 2 }])
    }
  })

  it('rejects non-integer, zero and oversized quantities', () => {
    for (const quantity of [0, 1.5, 100, -1, '2', Number.NaN]) {
      expect(validateCheckoutInput(customer, [{ productId: 1, quantity }])).toEqual({
        ok: false,
        error: 'invalid_input',
      })
    }
  })

  it('merges duplicate products and caps the merged quantity', () => {
    const merged = validateCheckoutInput(customer, [item, item])
    expect(merged.ok && merged.value.items).toEqual([{ productId: 1, quantity: 4 }])
    const tooMany = validateCheckoutInput(customer, [
      { productId: 1, quantity: 60 },
      { productId: 1, quantity: 60 },
    ])
    expect(tooMany).toEqual({ ok: false, error: 'invalid_input' })
  })

  it('caps the number of distinct products at 50', () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ productId: i + 1, quantity: 1 }))
    expect(validateCheckoutInput(customer, items)).toEqual({ ok: false, error: 'invalid_input' })
  })

  it('rejects overlong names and notes', () => {
    expect(validateCheckoutInput({ ...customer, firstName: 'x'.repeat(101) }, [item])).toEqual({
      ok: false,
      error: 'invalid_input',
    })
    expect(validateCheckoutInput({ ...customer, pickupNotes: 'x'.repeat(501) }, [item])).toEqual({
      ok: false,
      error: 'invalid_input',
    })
  })

  it('returns missing_address instead of throwing on address: {} for delivery', () => {
    expect(
      validateCheckoutInput({ ...customer, shippingMethod: 'delivery', address: {} }, [item]),
    ).toEqual({ ok: false, error: 'missing_address' })
    expect(
      validateCheckoutInput({ ...customer, shippingMethod: 'delivery', address: 'x' }, [item]),
    ).toEqual({ ok: false, error: 'invalid_input' })
  })

  it('rejects wrong shapes without throwing', () => {
    expect(validateCheckoutInput(null, [item])).toEqual({ ok: false, error: 'invalid_input' })
    expect(validateCheckoutInput(customer, 'x')).toEqual({ ok: false, error: 'invalid_input' })
    expect(validateCheckoutInput({ ...customer, email: 42 }, [item])).toEqual({
      ok: false,
      error: 'invalid_input',
    })
    expect(validateCheckoutInput({ ...customer, privacyConsent: 'yes' }, [item])).toEqual({
      ok: false,
      error: 'privacy_consent_required',
    })
  })
})

describe('customerFillInUpdate (audit item 11)', () => {
  const incoming = {
    firstName: 'Mallory',
    lastName: 'X',
    phone: '000',
    newsletterOptIn: false,
    privacyConsentAt: '2026-12-16T00:00:00.000Z',
    address: { street: 'Evil 1', city: 'C', postalCode: '1000', country: 'DK' },
  }

  it('changes nothing on a complete existing customer', () => {
    expect(
      customerFillInUpdate(
        {
          firstName: 'Ana',
          lastName: 'Pop',
          phone: '111',
          newsletterOptIn: true,
          privacyConsentAt: '2026-01-01T00:00:00.000Z',
          address: { street: 'Real 2', city: 'K', postalCode: '2000' },
        },
        incoming,
      ),
    ).toBeNull()
  })

  it('fills only blank fields and never switches the newsletter off', () => {
    const update = customerFillInUpdate(
      { firstName: 'Ana', lastName: '', phone: null, newsletterOptIn: true, privacyConsentAt: null },
      incoming,
    )
    expect(update).toEqual({
      lastName: 'X',
      phone: '000',
      privacyConsentAt: '2026-12-16T00:00:00.000Z',
      address: incoming.address,
    })
  })

  it('switches the newsletter on when asked', () => {
    expect(
      customerFillInUpdate(
        { firstName: 'a', lastName: 'b', phone: 'c', newsletterOptIn: false, privacyConsentAt: 'x' },
        { ...incoming, newsletterOptIn: true, address: undefined },
      ),
    ).toEqual({ newsletterOptIn: true })
  })
})

describe('createOrder', () => {
  it('prices from the catalogue, uses the catalogue title and returns the total (items 9, 12)', async () => {
    const payload = mockPayload()
    const result = await createOrder(
      {
        customer: customer as never,
        items: [{ productId: 1, quantity: 3, title: 'Client says FREE', priceDkk: 0 } as never],
        locale: 'da',
      },
      deps(payload),
    )
    expect(result).toMatchObject({ ok: true, totalDkk: 75 })
    const orderCreate = payload.create.mock.calls.find(
      (c) => (c[0] as { collection: string }).collection === 'orders',
    )?.[0] as unknown as { data: { lineItems: { productName: string }[]; locale: string } }
    expect(orderCreate.data.lineItems[0].productName).toBe('Catalogue title')
    expect(orderCreate.data.locale).toBe('da')
  })

  it('does not overwrite an existing customer found by email (item 11)', async () => {
    const payload = mockPayload({
      id: 5,
      firstName: 'Real',
      lastName: 'Owner',
      phone: '123',
      newsletterOptIn: true,
      privacyConsentAt: '2026-01-01T00:00:00.000Z',
    })
    const result = await createOrder(
      { customer: customer as never, items: [{ productId: 1, quantity: 1 } as never] },
      deps(payload),
    )
    expect(result.ok).toBe(true)
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('returns invalid_input for a malformed request instead of throwing', async () => {
    const payload = mockPayload()
    const result = await createOrder(
      { customer: { ...customer, shippingMethod: 'delivery', address: {} } as never, items: [{ productId: 1, quantity: 1 } as never] },
      deps(payload),
    )
    expect(result).toEqual({ ok: false, error: 'missing_address' })
    expect(payload.create).not.toHaveBeenCalled()
  })
})

