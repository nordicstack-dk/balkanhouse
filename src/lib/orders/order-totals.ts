import { SHIPPING_METHOD } from '@/lib/contracts'
import { toFiniteNumber } from '@/lib/orders/line-item-row-path'
import { fromOre, toOre } from '@/lib/pricing'

export type OrderLineItemInput = {
  unitPriceDkk?: number | null
  quantity?: number | null
  lineTotalDkk?: number | null
  lineTotalOverridden?: boolean | null
  [key: string]: unknown
}

/** Line total in integer øre: unit price (rounded to øre) × quantity (audit item 10). */
export function computeLineTotalDkk(unitPriceDkk: number, quantity: number): number {
  return fromOre(Math.round(toOre(unitPriceDkk) * quantity))
}

export function normalizeLineItem<T extends OrderLineItemInput>(
  item: T,
): T & { lineTotalDkk: number } {
  const unitPriceDkk = item.unitPriceDkk ?? 0
  const quantity = item.quantity ?? 0
  const computedTotal = computeLineTotalDkk(unitPriceDkk, quantity)

  if (item.lineTotalOverridden === true && item.lineTotalDkk != null) {
    return {
      ...item,
      lineTotalDkk: item.lineTotalDkk,
    }
  }

  return {
    ...item,
    lineTotalDkk: computedTotal,
  }
}

export type OrderTotalsInput = {
  lineItems?: OrderLineItemInput[] | null
  shippingCostDkk?: number | null
  discountDkk?: number | null
}

export type OrderTotals = {
  lineItems: Array<OrderLineItemInput & { lineTotalDkk: number }>
  subtotalDkk: number
  totalDkk: number
}

export function computeOrderTotals(input: OrderTotalsInput): OrderTotals {
  const lineItems = (input.lineItems ?? []).map(normalizeLineItem)
  // Summed in integer øre so totals never drift by a float øre (audit item 10).
  const subtotalOre = lineItems.reduce((sum, line) => sum + toOre(line.lineTotalDkk), 0)
  const shippingOre = toOre(input.shippingCostDkk ?? 0)
  const discountOre = toOre(input.discountDkk ?? 0)
  const subtotalDkk = fromOre(subtotalOre)
  const totalDkk = fromOre(Math.max(0, subtotalOre + shippingOre - discountOre))

  return { lineItems, subtotalDkk, totalDkk }
}

export type OrderTotalsBreakdown = {
  shippingCostDkk: number
  discountDkk: number
  /** A delivery order always shows its delivery row, also when delivery is free. */
  showShipping: boolean
  showDiscount: boolean
  /** False when the total is simply the sum of the lines. */
  hasBreakdown: boolean
}

/**
 * Which rows belong between an order's lines and its total, so the order
 * emails and the confirmation page explain the total the same way.
 */
export function orderTotalsBreakdown(order: {
  shippingMethod?: string | null
  shippingCostDkk?: number | null
  discountDkk?: number | null
}): OrderTotalsBreakdown {
  const shippingCostDkk = order.shippingCostDkk ?? 0
  const discountDkk = order.discountDkk ?? 0
  const showShipping = shippingCostDkk > 0 || order.shippingMethod === SHIPPING_METHOD.DELIVERY
  const showDiscount = discountDkk > 0

  return {
    shippingCostDkk,
    discountDkk,
    showShipping,
    showDiscount,
    hasBreakdown: showShipping || showDiscount,
  }
}

type FormFieldLike = { value?: unknown; rows?: unknown[] | null }

/**
 * Reads what computeOrderTotals needs out of the admin form state (flat
 * `lineItems.0.quantity` paths), so the order form can show the same totals
 * the server will store on save.
 */
export function orderTotalsInputFromFormState(
  fields: Record<string, FormFieldLike | undefined>,
): OrderTotalsInput {
  const rowCount = fields.lineItems?.rows?.length ?? toFiniteNumber(fields.lineItems?.value) ?? 0
  const lineItems: OrderLineItemInput[] = []

  for (let index = 0; index < rowCount; index += 1) {
    const row = `lineItems.${index}`
    lineItems.push({
      unitPriceDkk: toFiniteNumber(fields[`${row}.unitPriceDkk`]?.value),
      quantity: toFiniteNumber(fields[`${row}.quantity`]?.value),
      lineTotalDkk: toFiniteNumber(fields[`${row}.lineTotalDkk`]?.value),
      lineTotalOverridden: fields[`${row}.lineTotalOverridden`]?.value === true,
    })
  }

  return {
    lineItems,
    shippingCostDkk: toFiniteNumber(fields.shippingCostDkk?.value),
    discountDkk: toFiniteNumber(fields.discountDkk?.value),
  }
}

type OrderTotalsDoc = {
  lineItems?: OrderLineItemInput[] | null
  shippingCostDkk?: number | null
  discountDkk?: number | null
}

export function syncOrderTotalsData<T extends Record<string, unknown>>(
  data: T,
  originalDoc?: OrderTotalsDoc | null,
): T {
  const lineItems = (data.lineItems ?? originalDoc?.lineItems) as OrderLineItemInput[] | undefined
  if (!lineItems?.length) {
    return data
  }

  const shippingCostDkk = (data.shippingCostDkk ?? originalDoc?.shippingCostDkk ?? 0) as number
  const discountDkk = (data.discountDkk ?? originalDoc?.discountDkk ?? 0) as number
  const totals = computeOrderTotals({ lineItems, shippingCostDkk, discountDkk })

  return {
    ...data,
    lineItems: totals.lineItems,
    subtotalDkk: totals.subtotalDkk,
    totalDkk: totals.totalDkk,
  }
}
