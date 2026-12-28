import { SHIPPING_METHOD } from '@/lib/contracts'

/**
 * An order keeps its own copy ("snapshot") of the customer's contact details,
 * so it stays readable after the customer record changes or is anonymised.
 * Checkout writes that copy itself. In the admin, choosing a saved customer
 * fills it in: live in the form (OrderCustomerField) and again on the server
 * when an order is created (Orders beforeValidate), both through this module.
 *
 * Client-safe: no server imports.
 */
export type CustomerSnapshotSource = {
  firstName?: string | null
  lastName?: string | null
  phone?: string | null
  email?: string | null
  anonymisedAt?: string | null
  address?: {
    street?: string | null
    city?: string | null
    postalCode?: string | null
  } | null
}

/** Order field ← customer field. */
const CONTACT_FIELDS = [
  ['customerFirstName', 'firstName'],
  ['customerLastName', 'lastName'],
  ['customerPhone', 'phone'],
  ['customerEmail', 'email'],
] as const

const ADDRESS_FIELDS = ['street', 'city', 'postalCode'] as const

export const ORDER_ADDRESS_GROUP = 'customerAddress'

export function isBlankText(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true
  }

  return typeof value === 'string' && value.trim() === ''
}

/** The id behind a relationship value: a bare id, an id string, or a populated doc. */
export function relationId(value: unknown): number | string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }

  if (typeof value === 'string') {
    return value.trim() === '' ? null : value.trim()
  }

  if (typeof value === 'object' && value !== null && 'id' in value) {
    return relationId((value as { id?: unknown }).id)
  }

  return null
}

/**
 * What a customer record offers an order, keyed by the order's form path
 * (`customerFirstName`, `customerAddress.street`, ...). Blank customer values
 * are left out. The address is only offered for a delivery order, so a pickup
 * order never picks up an address from an earlier delivery. An anonymised
 * customer offers nothing: its fields hold placeholders, not contact details.
 */
export function customerSnapshotValues(
  customer: CustomerSnapshotSource | null | undefined,
  options: { includeAddress: boolean },
): Record<string, string> {
  const values: Record<string, string> = {}
  if (!customer || customer.anonymisedAt) {
    return values
  }

  for (const [orderField, customerField] of CONTACT_FIELDS) {
    const value = customer[customerField]
    if (typeof value === 'string' && !isBlankText(value)) {
      values[orderField] = value
    }
  }

  if (options.includeAddress) {
    for (const field of ADDRESS_FIELDS) {
      const value = customer.address?.[field]
      if (typeof value === 'string' && !isBlankText(value)) {
        values[`${ORDER_ADDRESS_GROUP}.${field}`] = value
      }
    }
  }

  return values
}

/** True when a customer record could still add something to this order data. */
export function orderNeedsCustomerSnapshot(data: Record<string, unknown>): boolean {
  if (CONTACT_FIELDS.some(([orderField]) => isBlankText(data[orderField]))) {
    return true
  }

  if (data.shippingMethod !== SHIPPING_METHOD.DELIVERY) {
    return false
  }

  const address = (data[ORDER_ADDRESS_GROUP] ?? {}) as Record<string, unknown>
  return ADDRESS_FIELDS.some((field) => isBlankText(address[field]))
}

/**
 * Fills the order's blank contact fields from the customer. Values that are
 * already there always win, so this never overwrites what was typed or sent.
 */
export function applyCustomerSnapshot<T extends Record<string, unknown>>(
  data: T,
  customer: CustomerSnapshotSource | null | undefined,
): T {
  const values = customerSnapshotValues(customer, {
    includeAddress: data.shippingMethod === SHIPPING_METHOD.DELIVERY,
  })

  const next: Record<string, unknown> = { ...data }
  const addressPrefix = `${ORDER_ADDRESS_GROUP}.`

  for (const [path, value] of Object.entries(values)) {
    if (path.startsWith(addressPrefix)) {
      const field = path.slice(addressPrefix.length)
      const address = { ...((next[ORDER_ADDRESS_GROUP] ?? {}) as Record<string, unknown>) }
      if (isBlankText(address[field])) {
        address[field] = value
        next[ORDER_ADDRESS_GROUP] = address
      }
    } else if (isBlankText(next[path])) {
      next[path] = value
    }
  }

  return next as T
}
