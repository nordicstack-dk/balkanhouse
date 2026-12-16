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
