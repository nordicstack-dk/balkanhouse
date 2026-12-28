import { describe, expect, it, vi } from 'vitest'

// Orders pulls in lib code that imports the full Payload config; this spec
// only needs the collection object, so keep buildConfig out of the run.
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))

import { Orders } from '@/collections/Orders'
import {
  applyCustomerSnapshot,
  customerSnapshotValues,
  orderNeedsCustomerSnapshot,
  relationId,
} from '@/lib/orders/customer-snapshot'
import { ORDER_NUMBER_PATTERN } from '@/lib/orders/order-number'

// Creating an order in the admin: the owner picks a saved customer and adds
// lines; the order number, the customer's contact details and the totals are
// worked out for them instead of failing as "required".

const ana = {
  id: 7,
  firstName: 'Ana',
  lastName: 'Popescu',
  phone: '+45 12 34 56 78',
  email: 'ana@example.invalid',
  address: { street: 'Nørrebrogade 1', city: 'København N', postalCode: '2200', country: 'DK' },
}

describe('customerSnapshotValues', () => {
  it('offers the contact fields, and the address only for delivery', () => {
    expect(customerSnapshotValues(ana, { includeAddress: false })).toEqual({
      customerFirstName: 'Ana',
      customerLastName: 'Popescu',
      customerPhone: '+45 12 34 56 78',
      customerEmail: 'ana@example.invalid',
    })
    expect(customerSnapshotValues(ana, { includeAddress: true })).toMatchObject({
      'customerAddress.street': 'Nørrebrogade 1',
      'customerAddress.city': 'København N',
      'customerAddress.postalCode': '2200',
    })
  })

  it('leaves out blank values and offers nothing for an anonymised customer', () => {
    expect(
      customerSnapshotValues({ firstName: 'Ana', lastName: ' ', phone: null }, { includeAddress: true }),
    ).toEqual({ customerFirstName: 'Ana' })
    expect(
      customerSnapshotValues({ ...ana, anonymisedAt: '2026-01-01T00:00:00.000Z' }, { includeAddress: true }),
    ).toEqual({})
    expect(customerSnapshotValues(null, { includeAddress: true })).toEqual({})
  })
})

describe('applyCustomerSnapshot', () => {
  it('fills blank fields and keeps what is already there', () => {
    const filled = applyCustomerSnapshot(
      { customer: 7, customerFirstName: 'Anca', customerLastName: '', shippingMethod: 'pickup' },
      ana,
    )
    expect(filled).toMatchObject({
      customerFirstName: 'Anca',
      customerLastName: 'Popescu',
      customerPhone: '+45 12 34 56 78',
      customerEmail: 'ana@example.invalid',
    })
    expect(filled).not.toHaveProperty('customerAddress')
  })

  it('fills the blank parts of a delivery address', () => {
    const filled = applyCustomerSnapshot(
      { shippingMethod: 'delivery', customerAddress: { city: 'Aarhus', country: 'DK' } },
      ana,
    )
    expect(filled.customerAddress).toEqual({
      street: 'Nørrebrogade 1',
      city: 'Aarhus',
      postalCode: '2200',
      country: 'DK',
    })
  })
})

describe('orderNeedsCustomerSnapshot', () => {
  const complete = {
    customerFirstName: 'Ana',
    customerLastName: 'Popescu',
    customerPhone: '1',
    customerEmail: 'ana@example.invalid',
  }

  it('is false when checkout already sent everything', () => {
    expect(orderNeedsCustomerSnapshot({ ...complete, shippingMethod: 'pickup' })).toBe(false)
    expect(
      orderNeedsCustomerSnapshot({
        ...complete,
        shippingMethod: 'delivery',
        customerAddress: { street: 'a', city: 'b', postalCode: 'c' },
      }),
    ).toBe(false)
  })

  it('is true when a contact field or a delivery address part is blank', () => {
    expect(orderNeedsCustomerSnapshot({ ...complete, customerPhone: '' })).toBe(true)
    expect(orderNeedsCustomerSnapshot({ ...complete, shippingMethod: 'delivery' })).toBe(true)
  })
})

describe('relationId', () => {
  it('reads a bare id, an id string and a populated document', () => {
    expect(relationId(7)).toBe(7)
    expect(relationId('7')).toBe('7')
    expect(relationId({ id: 7 })).toBe(7)
    expect(relationId('')).toBeNull()
    expect(relationId(null)).toBeNull()
  })
})

describe('Orders beforeValidate (new order)', () => {
  const hook = Orders.hooks!.beforeValidate![0] as (args: {
    data?: Record<string, unknown>
    operation: 'create' | 'update'
    req: unknown
  }) => Promise<Record<string, unknown> | undefined>

  function reqWith(customer: unknown) {
    const findByID = vi.fn().mockResolvedValue(customer)
    return { req: { payload: { findByID } }, findByID }
  }

  const line = { sku: 'A1', productName: 'Zacuscă', unit: 'piece', unitPriceDkk: 25.5, quantity: 2 }

  it('fills the order number, the customer details and the totals', async () => {
    const { req, findByID } = reqWith(ana)
    const data = await hook({
      operation: 'create',
      req,
      data: { customer: 7, lineItems: [line], shippingCostDkk: 49, discountDkk: 10 },
    })

    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'customers', id: 7, depth: 0 }),
    )
    expect(data).toMatchObject({
      customerFirstName: 'Ana',
      customerLastName: 'Popescu',
      customerPhone: '+45 12 34 56 78',
      customerEmail: 'ana@example.invalid',
      subtotalDkk: 51,
      totalDkk: 90,
    })
    expect(data!.orderNumber).toMatch(ORDER_NUMBER_PATTERN)
    expect((data!.lineItems as { lineTotalDkk: number }[])[0].lineTotalDkk).toBe(51)
  })

  it('does not look the customer up when the order already has the details', async () => {
    const { req, findByID } = reqWith(ana)
    const data = await hook({
      operation: 'create',
      req,
      data: {
        orderNumber: 'BH-KEEP0000-AAAAAAAA',
        customer: 7,
        customerFirstName: 'Maria',
        customerLastName: 'Ionescu',
        customerPhone: '2',
        customerEmail: 'maria@example.invalid',
        shippingMethod: 'pickup',
        lineItems: [line],
      },
    })

    expect(findByID).not.toHaveBeenCalled()
    expect(data).toMatchObject({ orderNumber: 'BH-KEEP0000-AAAAAAAA', customerFirstName: 'Maria' })
  })

  it('leaves the fields blank (for validation to report) when the customer is gone', async () => {
    const { req } = reqWith(null)
    const data = await hook({ operation: 'create', req, data: { customer: 99, lineItems: [line] } })
    expect(data).not.toHaveProperty('customerFirstName')
    expect(data).toMatchObject({ subtotalDkk: 51, totalDkk: 51 })
  })

  it('does nothing on update', async () => {
    const { req, findByID } = reqWith(ana)
    const input = { customer: 7, customerFirstName: '' }
    expect(await hook({ operation: 'update', req, data: input })).toBe(input)
    expect(findByID).not.toHaveBeenCalled()
  })
})
