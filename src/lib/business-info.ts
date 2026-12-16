import type { Setting } from '@/payload-types'

/**
 * The business and pickup details from Site Settings, trimmed, with every
 * empty value dropped. Callers render a field only when it is present, so an
 * empty Settings global shows nothing rather than placeholder company data
 * (audit items 26 and 28).
 */
export type BusinessInfo = {
  legalName?: string
  address?: string
  cvr?: string
  pickupAddress?: string
  pickupHours?: string
  /** Flat home-delivery price; undefined means none is configured. */
  deliveryPriceDkk?: number
  /** Products subtotal from which home delivery is free; undefined means no threshold. */
  freeDeliveryAboveDkk?: number
}

function clean(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function businessInfoFromSettings(settings: Partial<Setting> | null | undefined): BusinessInfo {
  const s = (settings ?? {}) as Partial<Setting> & Record<string, unknown>
  const cityLine = [clean(s.postalCode), clean(s.city)].filter(Boolean).join(' ')
  const address = [clean(s.addressLine), cityLine || undefined].filter(Boolean).join(', ')
  const price = s.deliveryPriceDkk
  const freeAbove = s.freeDeliveryAboveDkk
  return {
    legalName: clean(s.legalName),
    address: address || undefined,
    cvr: clean(s.cvr),
    pickupAddress: clean(s.pickupAddress),
    pickupHours: clean(s.pickupHours),
    deliveryPriceDkk: typeof price === 'number' && price >= 0 ? price : undefined,
    freeDeliveryAboveDkk: typeof freeAbove === 'number' && freeAbove >= 0 ? freeAbove : undefined,
  }
}

/**
 * Delivery cost for an order (audit item 28), shared by checkout and
 * createOrder so the two always agree: pickup is free; home delivery costs the
 * configured price, or nothing once the products subtotal reaches the
 * free-delivery threshold; 0 when no price is configured.
 */
export function deliveryCostDkk(
  info: Pick<BusinessInfo, 'deliveryPriceDkk' | 'freeDeliveryAboveDkk'>,
  subtotalDkk: number,
  isDelivery: boolean,
): number {
  if (!isDelivery || info.deliveryPriceDkk == null) return 0
  if (info.freeDeliveryAboveDkk != null && subtotalDkk >= info.freeDeliveryAboveDkk) return 0
  return info.deliveryPriceDkk
}

/** "Legal name · Address · CVR 12345678", only the parts that are filled in. */
export function legalLine(info: BusinessInfo, cvrLabel = 'CVR'): string | null {
  const parts = [info.legalName, info.address, info.cvr ? `${cvrLabel} ${info.cvr}` : undefined].filter(
    Boolean,
  )
  return parts.length ? parts.join(' · ') : null
}
