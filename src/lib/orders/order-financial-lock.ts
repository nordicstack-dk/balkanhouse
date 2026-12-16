import { ValidationError } from 'payload'

import { ORDER_STATUS, type OrderStatus } from '@/lib/contracts'
import type { Order } from '@/payload-types'

export const FINANCIALLY_LOCKED_ORDER_STATUSES = [
  ORDER_STATUS.PAID,
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.CANCELLED,
] as const satisfies readonly OrderStatus[]

export type FinanciallyLockedOrderStatus = (typeof FINANCIALLY_LOCKED_ORDER_STATUSES)[number]

const CANCELLABLE_ORDER_STATUSES = [ORDER_STATUS.PAID, ORDER_STATUS.SHIPPED] as const

const FINANCIAL_SCALAR_FIELDS = [
  'subtotalDkk',
  'shippingCostDkk',
  'discountDkk',
  'totalDkk',
  'hasAdminAdjustments',
] as const

type OrderLineItem = NonNullable<Order['lineItems']>[number]

type LineItemFinancialSnapshot = {
  sku: string
  productName: string
  unit: string
  unitPriceDkk: number
  quantity: number
  lineTotalDkk: number
  productId: number | null
}

export function isOrderFinanciallyLocked(status: OrderStatus | null | undefined): boolean {
  return (
    status != null &&
    FINANCIALLY_LOCKED_ORDER_STATUSES.includes(status as FinanciallyLockedOrderStatus)
  )
}

/**
 * Whether an order's financial fields are frozen: after payment, shipping or
 * cancellation, and also while a payment link is live (awaiting_payment with a
 * gateway session), because the amount was fixed at Frisbii when the link was
 * created (audit item 3). The operator uses "Cancel payment link" first.
 */
export function isOrderFinanciallyLockedDoc(
  doc?: Pick<Order, 'status' | 'paymentReference'> | null,
): boolean {
  if (!doc) return false
  if (isOrderFinanciallyLocked(doc.status)) return true
  return doc.status === ORDER_STATUS.AWAITING_PAYMENT && Boolean(doc.paymentReference?.trim())
}

export function canUpdateOrderFinancialFields(
  doc?: Pick<Order, 'status' | 'paymentReference'> | null,
): boolean {
  return !isOrderFinanciallyLockedDoc(doc)
}

export function isOrderCancellationTransition(
  data: Partial<Order>,
  originalDoc: Order,
): boolean {
  return (
    data.status === ORDER_STATUS.CANCELLED &&
    originalDoc.status !== ORDER_STATUS.CANCELLED &&
    CANCELLABLE_ORDER_STATUSES.includes(
      originalDoc.status as (typeof CANCELLABLE_ORDER_STATUSES)[number],
    )
  )
}

function normalizeProductId(product: OrderLineItem['product']): number | null {
  if (product == null) {
    return null
  }

  if (typeof product === 'number') {
    return product
  }

  if (typeof product === 'object' && 'id' in product && typeof product.id === 'number') {
    return product.id
  }

  return null
}

function normalizeLineItemFinancial(item: OrderLineItem): LineItemFinancialSnapshot {
  return {
    sku: String(item.sku ?? ''),
    productName: String(item.productName ?? ''),
    unit: String(item.unit ?? ''),
    unitPriceDkk: Number(item.unitPriceDkk ?? 0),
    quantity: Number(item.quantity ?? 0),
    lineTotalDkk: Number(item.lineTotalDkk ?? 0),
    productId: normalizeProductId(item.product),
  }
}

function lineItemsFinanciallyEqual(
  nextLineItems: Order['lineItems'] | undefined | null,
  originalLineItems: Order['lineItems'] | undefined | null,
): boolean {
  const next = (nextLineItems ?? []).map(normalizeLineItemFinancial)
  const original = (originalLineItems ?? []).map(normalizeLineItemFinancial)

  if (next.length !== original.length) {
    return false
  }

  return next.every((item, index) => {
    const other = original[index]
    return (
      item.sku === other.sku &&
      item.productName === other.productName &&
      item.unit === other.unit &&
      item.unitPriceDkk === other.unitPriceDkk &&
      item.quantity === other.quantity &&
      item.lineTotalDkk === other.lineTotalDkk &&
      item.productId === other.productId
    )
  })
}

function financialScalarEqual(
  field: (typeof FINANCIAL_SCALAR_FIELDS)[number],
  nextValue: unknown,
  originalValue: unknown,
): boolean {
  if (field === 'hasAdminAdjustments') {
    return Boolean(nextValue) === Boolean(originalValue)
  }

  return Number(nextValue ?? 0) === Number(originalValue ?? 0)
}

function getChangedFinancialFields(data: Partial<Order>, originalDoc: Order): string[] {
  const changed: string[] = []

  if (
    data.lineItems !== undefined &&
    !lineItemsFinanciallyEqual(data.lineItems, originalDoc.lineItems)
  ) {
    changed.push('lineItems')
  }

  for (const field of FINANCIAL_SCALAR_FIELDS) {
    if (
      data[field] !== undefined &&
      !financialScalarEqual(field, data[field], originalDoc[field])
    ) {
      changed.push(field)
    }
  }

  return changed
}

export function assertOrderFinancialFieldsUnchanged(
  data: Partial<Order> | undefined,
  originalDoc: Order | undefined,
): void {
  if (!data || !originalDoc || !isOrderFinanciallyLockedDoc(originalDoc)) {
    return
  }

  const changedFields = getChangedFinancialFields(data, originalDoc)
  if (changedFields.length === 0) {
    return
  }

  throw new ValidationError({
    collection: 'orders',
    errors: changedFields.map((path) => ({
      path,
      message:
        originalDoc.status === ORDER_STATUS.AWAITING_PAYMENT
          ? 'Financial fields are locked while a payment link is live. Use "Cancel payment link" first, then edit and send a new link.'
          : 'Financial fields cannot be changed after the order has been paid, shipped, or cancelled.',
    })),
  })
}
