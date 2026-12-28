import { ORDER_STATUS } from '@/lib/contracts'
import { maskEmail } from '@/lib/log'
import { parseOrderNumberParam } from '@/lib/orders/order-number'
import { orderTotalsBreakdown } from '@/lib/orders/order-totals'
import { verifyPaymentOnReturn } from '@/lib/orders/verify-payment-return'
import { formatPriceDkk, includedVatDkk } from '@/lib/pricing'
import { businessInfoFromSettings } from '@/lib/business-info'
import { getSiteSettings } from '@/lib/storefront'
import type { Order } from '@/payload-types'
import { getPayloadClient } from '@/lib/payload'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { after } from 'next/server'

import { Link } from '@/i18n/navigation'
import type { Locale } from '@/i18n/routing'

type Props = {
  params: Promise<{ locale: string }>
  // A repeated key (`?order=a&order=b`) arrives as an array.
  searchParams: Promise<{ order?: string | string[] }>
}

// Cap the function so a slow DB/gateway can never hang the return page to the
// platform ceiling (prod logs 2026-07-20 showed a 300s runtime timeout here).
export const maxDuration = 20

export default async function CheckoutConfirmationPage({ params, searchParams }: Props) {
  const { locale } = await params
  const { order: rawOrder } = await searchParams
  // Only a well-formed order number is ever looked up or printed (security
  // review AUTHZ-1). An array, free text or anything else is treated as
  // not_found, so the page can never be made to echo attacker text, not even in
  // the 'unknown' (slow lookup) state below.
  const orderNumber = parseOrderNumberParam(rawOrder)
  setRequestLocale(locale as Locale)

  const [t, tPrice, settings] = await Promise.all([
    getTranslations('checkout'),
    getTranslations('price'),
    getSiteSettings().catch(() => null),
  ])
  // Legal name and CVR, only when filled in under Site Settings (item 28).
  const business = businessInfoFromSettings(settings)
  const seller = [business.legalName, business.cvr ? `CVR ${business.cvr}` : '']
    .filter(Boolean)
    .join(', ')

  // 'unknown' = the lookup did not finish in time or failed; the order may well
  // exist, so the customer sees the neutral received view (without analytics).
  let lookup: 'found' | 'not_found' | 'unknown' = 'not_found'
  let paymentVerified = false
  let foundOrder: Order | null = null

  if (orderNumber) {
    // Verify the charge with Frisbii and mark the order paid on return. This is
    // the reliable confirmation path — the async webhook may be delayed or not
    // yet configured, so the customer's return is when we confirm payment.
    // applyPaymentWebhook underneath is idempotent, so racing the webhook is safe.
    //
    // Crucially, this must NEVER surface an error to a customer who just paid:
    // a slow or unavailable DB/gateway degrades to the order-received view
    // (the webhook, or a refresh, reconciles the paid status), instead of a
    // 500/504. A 12s race guarantees the page returns promptly regardless.
    //
    // The Payload client is obtained inside the raced work (a cold start counts
    // against the 12 s), and the whole chain is registered with after() so the
    // platform keeps the function alive until it finishes, including the paid
    // email it may send, even when the race returns first (audit item 20).
    const verificationPromise = (async () => {
      const payload = await getPayloadClient()
      return verifyPaymentOnReturn(payload, orderNumber)
    })()
    try {
      after(verificationPromise.catch(() => null))
    } catch {
      // No request scope (should not happen in a page); the race still runs.
    }

    lookup = 'unknown'
    try {
      const verification = await Promise.race([
        verificationPromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000)),
      ])
      if (verification) {
        lookup = verification.order ? 'found' : 'not_found'
        foundOrder = verification.order
        paymentVerified =
          verification.applied || verification.order?.status === ORDER_STATUS.PAID
      }
    } catch (err) {
      console.error('[confirmation] payment verification failed; showing received state', err)
    }
  }

  const isPaymentConfirmation = paymentVerified
  // Subtotal, delivery and discount, shown when the total is more than the sum
  // of the lines, the same rows as in the order emails.
  const breakdown = foundOrder ? orderTotalsBreakdown(foundOrder) : null

  if (lookup === 'not_found') {
    // Never echo an arbitrary ?order= value or count it as a sale (audit item 14).
    return (
      <div className="rounded-shell mx-auto max-w-lg bg-paper p-10 text-center shadow-lift ring-1 ring-line/60">
        <h1 className="text-3xl font-bold text-text">{t('orderNotFoundTitle')}</h1>
        <p className="mx-auto mt-4 max-w-sm leading-relaxed text-text-muted">
          {t('orderNotFoundMessage')}
        </p>
        <Link
          href="/shop"
          className="mt-8 inline-flex items-center rounded-full bg-burgundy px-7 py-3 font-semibold text-cream shadow-soft transition-all duration-500 ease-glide hover:bg-burgundy-dark hover:shadow-lift"
        >
          {t('backToShop')}
        </Link>
      </div>
    )
  }

  return (
    <div className="rounded-shell mx-auto max-w-lg bg-paper p-10 text-center shadow-lift ring-1 ring-line/60">
      {/* No analytics event here: order_placed is recorded server-side when the
          order is created (security review INPUT-6), so a page view, a refresh
          or a forged beacon is never counted as a sale. */}
      {/* Drawn check in its own well — the ✓ glyph rendered at a different weight
          and baseline in every font that happened to serve it. */}
      <div
        className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-success/12 text-success ring-1 ring-success/25"
        aria-hidden
      >
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12.5l5 5L20 6.5" />
        </svg>
      </div>
      <h1 className="text-3xl font-bold text-text">
        {isPaymentConfirmation ? t('paymentConfirmedTitle') : t('confirmationTitle')}
      </h1>
      <p className="mx-auto mt-4 max-w-sm leading-relaxed text-text-muted">
        {isPaymentConfirmation ? t('paymentConfirmedMessage') : t('confirmationMessage')}
      </p>
      {orderNumber && (
        <p className="rounded-core bh-nums mt-6 bg-cream px-4 py-3 text-sm text-text ring-1 ring-line">
          <span className="text-text-muted">{t('orderNumber')}: </span>
          <strong className="font-semibold tracking-wide">{orderNumber}</strong>
        </p>
      )}
      {/* The authoritative, server-priced total and where the email went
          (audit item 9). The address is masked: the page is reachable by
          anyone who has the order number. */}
      {foundOrder && (
        <dl className="bh-nums mt-3 space-y-1 text-sm text-text">
          {breakdown?.hasBreakdown && (
            <>
              <div>
                <dt className="inline text-text-muted">{t('subtotal')}: </dt>
                <dd className="inline">{formatPriceDkk(foundOrder.subtotalDkk)}</dd>
              </div>
              {breakdown.showShipping && (
                <div>
                  <dt className="inline text-text-muted">{t('shippingCost')}: </dt>
                  <dd className="inline">
                    {breakdown.shippingCostDkk > 0
                      ? formatPriceDkk(breakdown.shippingCostDkk)
                      : t('deliveryFree')}
                  </dd>
                </div>
              )}
              {breakdown.showDiscount && (
                <div>
                  <dt className="inline text-text-muted">{t('discount')}: </dt>
                  <dd className="inline">−{formatPriceDkk(breakdown.discountDkk)}</dd>
                </div>
              )}
            </>
          )}
          <div>
            <dt className="inline text-text-muted">{t('confirmationTotal')}: </dt>
            <dd className="inline font-semibold">
              {formatPriceDkk(foundOrder.totalDkk)}{' '}
              <span className="font-normal text-text-muted">{tPrice('inclVat')}</span>
            </dd>
          </div>
          {/* VAT contained in the total, 25 %, integer øre (item 28). */}
          <div>
            <dt className="inline text-text-muted">{tPrice('vatIncluded')}: </dt>
            <dd className="inline">{formatPriceDkk(includedVatDkk(foundOrder.totalDkk))}</dd>
          </div>
          {seller && (
            <div>
              <dt className="inline text-text-muted">{tPrice('seller')}: </dt>
              <dd className="inline">{seller}</dd>
            </div>
          )}
          <div>
            <dt className="inline text-text-muted">{t('confirmationEmail')}: </dt>
            <dd className="inline">{maskEmail(foundOrder.customerEmail)}</dd>
          </div>
        </dl>
      )}
      <Link
        href="/shop"
        className="group mt-8 inline-flex items-center gap-3 rounded-full bg-burgundy py-2 pl-7 pr-2 font-semibold text-cream shadow-soft transition-all duration-500 ease-glide hover:bg-burgundy-dark hover:shadow-lift active:scale-[0.98]"
      >
        {t('backToShop')}
        <span
          className="flex h-9 w-9 items-center justify-center rounded-full bg-cream/15 transition-transform duration-500 ease-spring group-hover:translate-x-0.5 group-hover:scale-105"
          aria-hidden
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </span>
      </Link>
    </div>
  )
}
