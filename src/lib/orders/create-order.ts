import { after } from 'next/server'

import {
  ORDER_STATUS,
  SHIPPING_METHOD,
  STOCK_STATUS,
  isPublishedStock,
  type ShippingMethod,
} from '@/lib/contracts'
import { customerFillInUpdate, validateCheckoutInput } from '@/lib/orders/checkout-input'
import { businessInfoFromSettings, deliveryCostDkk, type BusinessInfo } from '@/lib/business-info'
import type { CartItem } from '@/lib/cart'
import { readRequestHeaders, recordOrderPlaced } from '@/lib/analytics/server-events'
import { sendOrderReceived } from '@/lib/email/send-order-email'
import { createLogger, maskEmail } from '@/lib/log'
import { applyPromo } from '@/lib/pricing'
import { getPayloadClient } from '@/lib/payload'
import { generateOrderNumber } from '@/lib/orders/order-number'
import { computeLineTotalDkk, computeOrderTotals } from '@/lib/orders/order-totals'
import { getActivePromotions } from '@/lib/storefront'
import { getPromoPercentForProduct } from '@/lib/promotions'
import { routing } from '@/i18n/routing'
import type { Payload } from 'payload'
import type { Customer, Order, Promotion } from '@/payload-types'

const log = createLogger('checkout')

const ROUTING_LOCALES: readonly string[] = routing.locales
const DEFAULT_LOCALE: string = routing.defaultLocale

export type CustomerAddressInput = {
  street: string
  city: string
  postalCode: string
}

const DELIVERY_COUNTRY = 'DK'

export type CheckoutCustomerInput = {
  firstName: string
  lastName: string
  email: string
  phone: string
  shippingMethod: ShippingMethod
  address?: CustomerAddressInput
  pickupNotes?: string
  /** Required GDPR/privacy acceptance for storing personal data. */
  privacyConsent: boolean
  /** Optional newsletter subscription. */
  newsletterOptIn?: boolean
}

export type CreateOrderInput = {
  customer: CheckoutCustomerInput
  items: CartItem[]
  /** Shop language the customer ordered in; stored on the order for emails + payment return. */
  locale?: string
}

export type CreatedOrderLine = {
  productId: number
  productName: string
  quantity: number
  unitPriceDkk: number
  lineTotalDkk: number
}

export type CreateOrderResult =
  | {
      ok: true
      orderNumber: string
      orderId: number
      /** Authoritative total, priced on the server (audit item 9). */
      totalDkk: number
      lineItems: CreatedOrderLine[]
    }
  | { ok: false; error: string }

/** Injection points for tests; production uses the real Payload client and promotions. */
export type CreateOrderDeps = {
  payload?: Payload
  getPromotions?: () => Promise<Promotion[]>
  /** Records the analytics `order_placed` event; tests inject a spy. */
  trackOrderPlaced?: () => Promise<unknown>
}

/**
 * Binds the server-side `order_placed` analytics event to the current request
 * (security review INPUT-6). The headers are read now, inside the action's
 * request scope; the write itself runs after the response. Null outside a
 * request (scripts, tests): nothing is recorded.
 */
async function orderPlacedTrackerFromRequest(
  locale: string,
): Promise<(() => Promise<unknown>) | null> {
  const headers = await readRequestHeaders()
  return headers ? () => recordOrderPlaced(headers, { locale }) : null
}

/**
 * Rebuilds line items from the database instead of trusting the client cart.
 * The cart is only used for product identity and quantity; price, promotion,
 * unit and SKU are re-read at order time so expired promotions and tampered
 * localStorage values never reach an order. Returns null if any product no
 * longer exists, is unpublished (empty stock status), or is out of stock.
 */
async function buildVerifiedLineItems(
  payload: Payload,
  items: { productId: number; quantity: number }[],
  getPromotions: () => Promise<Promotion[]>,
) {
  const ids = items.map((item) => item.productId)

  const [productsResult, promotions] = await Promise.all([
    payload.find({
      collection: 'products',
      where: { id: { in: ids } },
      limit: ids.length,
      depth: 0,
    }),
    getPromotions(),
  ])
  const productsById = new Map(productsResult.docs.map((p) => [p.id, p]))

  const lineItems = []
  for (const item of items) {
    const product = productsById.get(item.productId)
    // Carts live in localStorage, so a product hidden (or emptied of stock)
    // after it was added must not be orderable.
    if (
      !product ||
      !isPublishedStock(product.stockStatus) ||
      product.stockStatus === STOCK_STATUS.OUT
    ) {
      return null
    }

    // Already validated as an integer 1..99 (validateCheckoutInput).
    const quantity = item.quantity
    const promoPercent = getPromoPercentForProduct(product.id, promotions)
    const unitPriceDkk = applyPromo(product.priceDkk, promoPercent)

    lineItems.push({
      product: product.id,
      sku: product.sku,
      // Always the catalogue title: the client cart's title is not trusted (item 12).
      productName: product.title,
      unit: product.unit,
      unitPriceDkk,
      quantity,
      lineTotalDkk: computeLineTotalDkk(unitPriceDkk, quantity),
    })
  }
  return lineItems
}

/**
 * Find-or-create a customer by email and return its id, so orders roll up to a
 * customer record (audit F29). Address is optional (pickup customers have none).
 * The caller treats this as best-effort — a failure must never lose the order.
 */
async function upsertCustomer(
  payload: Payload,
  data: {
    firstName: string
    lastName: string
    email: string
    phone: string
    address?: (CustomerAddressInput & { country: string }) | undefined
    newsletterOptIn: boolean
    privacyConsentAt: string
  },
): Promise<number> {
  // payload-types is regenerated out-of-band (payload generate:types). Bridge
  // with a cast until types include the consent/newsletter fields.
  const fields = {
    firstName: data.firstName,
    lastName: data.lastName,
    phone: data.phone,
    email: data.email,
    newsletterOptIn: data.newsletterOptIn,
    privacyConsentAt: data.privacyConsentAt,
    ...(data.address ? { address: data.address } : {}),
  } as unknown as Customer

  const existing = await payload.find({
    collection: 'customers',
    where: { email: { equals: data.email } },
    limit: 1,
    depth: 0,
  })

  const current = existing.docs[0]
  if (current) {
    // Anonymous checkout must not overwrite a customer it merely found by
    // email (audit item 11): only blank fields are filled in.
    const fillIn = customerFillInUpdate(current as never, {
      firstName: data.firstName,
      lastName: data.lastName,
      phone: data.phone,
      newsletterOptIn: data.newsletterOptIn,
      privacyConsentAt: data.privacyConsentAt,
      address: data.address,
    })
    if (fillIn) {
      await payload.update({
        collection: 'customers',
        id: current.id,
        data: fillIn as Partial<Customer>,
      })
    }
    return current.id
  }

  const created = await payload.create({ collection: 'customers', data: fields })
  return created.id
}

/**
 * Delivery settings from Site Settings (audit item 28): flat price and the
 * optional free-delivery threshold, used through deliveryCostDkk. With no
 * price configured delivery stays 0 (cost communicated at confirmation, as
 * before). A Settings read failure must not block checkout, so it falls back
 * to no price and logs.
 */
async function deliverySettings(payload: Payload): Promise<BusinessInfo> {
  try {
    const settings = await payload.findGlobal({ slug: 'settings', depth: 0 })
    return businessInfoFromSettings(settings)
  } catch (err) {
    log.warn('could not read the delivery price; using 0', { err })
    return {}
  }
}

export async function createOrder(
  input: CreateOrderInput,
  deps: CreateOrderDeps = {},
): Promise<CreateOrderResult> {
  const locale =
    typeof input?.locale === 'string' && ROUTING_LOCALES.includes(input.locale)
      ? input.locale
      : DEFAULT_LOCALE

  // Validate the whole input shape first (audit item 12): the server action
  // receives whatever the client sends.
  const validation = validateCheckoutInput(input?.customer, input?.items)
  if (!validation.ok) {
    log.warn('order rejected', { reason: validation.error })
    return { ok: false, error: validation.error }
  }
  const valid = validation.value
  const { firstName, lastName, email, phone, shippingMethod } = valid
  const customerAddress: (CustomerAddressInput & { country: string }) | undefined = valid.address
    ? { ...valid.address, country: DELIVERY_COUNTRY }
    : undefined

  log.info('order requested', {
    itemCount: valid.items.length,
    shippingMethod,
    locale,
  })

  try {
    const payload = deps.payload ?? (await getPayloadClient())
    const lineItems = await buildVerifiedLineItems(
      payload,
      valid.items,
      deps.getPromotions ?? getActivePromotions,
    )
    if (!lineItems) {
      log.warn('order rejected', { reason: 'unavailable_products', email: maskEmail(email) })
      return { ok: false, error: 'unavailable_products' }
    }

    // Same rule as the checkout summary: flat price, free from the threshold (item 28).
    const productsSubtotalDkk = computeOrderTotals({ lineItems }).subtotalDkk
    const shippingCostDkk = deliveryCostDkk(
      await deliverySettings(payload),
      productsSubtotalDkk,
      shippingMethod === SHIPPING_METHOD.DELIVERY,
    )
    const { subtotalDkk, totalDkk } = computeOrderTotals({ lineItems, shippingCostDkk })

    // Best-effort customer link (audit F29): never fails checkout — the order
    // keeps its own snapshot fields regardless of whether the customer write works.
    let customerId: number | undefined
    try {
      customerId = await upsertCustomer(payload, {
        firstName,
        lastName,
        email,
        phone,
        address: customerAddress,
        newsletterOptIn: valid.newsletterOptIn,
        privacyConsentAt: new Date().toISOString(),
      })
    } catch (err) {
      log.warn('customer upsert failed; order continues unlinked', {
        email: maskEmail(email),
        err,
      })
    }

    const baseData = {
      status: ORDER_STATUS.AWAITING_CONFIRMATION,
      customerFirstName: firstName,
      customerLastName: lastName,
      customerPhone: phone,
      customerEmail: email,
      ...(customerId ? { customer: customerId } : {}),
      pickupNotes: valid.pickupNotes,
      customerAddress,
      shippingMethod,
      lineItems,
      subtotalDkk,
      shippingCostDkk,
      discountDkk: 0,
      totalDkk,
      locale,
    }

    // Bounded retry (audit F30): a same-millisecond order-number collision on the
    // unique index surfaces as a create error; regenerating the number and
    // retrying turns a rare transient failure into a success. A non-collision
    // error simply fails again and falls through to the server_error handler.
    let created: Order | null = null
    let lastCreateErr: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        created = (await payload.create({
          collection: 'orders',
          data: { orderNumber: generateOrderNumber(), ...baseData },
        })) as Order
        break
      } catch (err) {
        lastCreateErr = err
        log.warn('order create attempt failed; retrying with a new number', {
          attempt,
          email: maskEmail(email),
        })
      }
    }
    if (!created) {
      throw lastCreateErr ?? new Error('order create failed')
    }
    const order = created

    log.info('order created', {
      orderNumber: order.orderNumber,
      orderId: order.id,
      email: maskEmail(email),
      shippingMethod,
      itemCount: lineItems.length,
      totalDkk,
    })

    // Send the confirmation email after the HTTP response is flushed. On Vercel
    // the serverless function is frozen the moment this action returns, which
    // kills a bare fire-and-forget promise before the Resend request ever leaves
    // the instance (the email silently never sends — works locally because the
    // Node process persists). after() registers the work with the runtime's
    // waitUntil so the function stays alive for it, without slowing checkout.
    const dispatchOrderEmail = () => {
      log.info('dispatching order-received email', {
        orderNumber: order.orderNumber,
        orderId: order.id,
        email: maskEmail(email),
      })
      return sendOrderReceived(order, { payload }).catch((err) => {
        log.error('order-received email failed', { orderId: order.id, email: maskEmail(email), err })
      })
    }
    try {
      after(dispatchOrderEmail)
    } catch {
      // Not inside a request scope (e.g. the smoke-test script) — send inline.
      void dispatchOrderEmail()
    }

    // Close the analytics funnel here, once per created order, instead of
    // trusting a beacon from the confirmation page (security review INPUT-6).
    // Best effort: a failure is logged and never affects the order.
    try {
      const track = deps.trackOrderPlaced ?? (await orderPlacedTrackerFromRequest(locale))
      if (track) {
        const recordAnalytics = () =>
          track().catch((err) => log.warn('order_placed analytics failed', { err }))
        try {
          after(recordAnalytics)
        } catch {
          // No request scope (tests, scripts): run it inline.
          await recordAnalytics()
        }
      }
    } catch (err) {
      log.warn('order_placed analytics skipped', { err })
    }

    return {
      ok: true,
      orderNumber: order.orderNumber,
      orderId: order.id,
      totalDkk,
      lineItems: lineItems.map((line) => ({
        productId: line.product,
        productName: line.productName,
        quantity: line.quantity,
        unitPriceDkk: line.unitPriceDkk,
        lineTotalDkk: line.lineTotalDkk,
      })),
    }
  } catch (err) {
    log.error('order creation failed', { email: maskEmail(email), err })
    return { ok: false, error: 'server_error' }
  }
}
