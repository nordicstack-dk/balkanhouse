'use client'

import { useState } from 'react'
import Image from 'next/image'
import { useLocale, useTranslations } from 'next-intl'

import { submitCheckout } from '@/app/(frontend)/actions/checkout'
import { useCart } from '@/components/cart/CartProvider'
import { Link, useRouter } from '@/i18n/navigation'
import { SHIPPING_METHOD, type ShippingMethod } from '@/lib/contracts'
import { formatPriceDkk, fromOre, toOre } from '@/lib/pricing'
import { cartLineOriginalTotal, cartLineTotal, cartSavings, cartSubtotal, hasPromo } from '@/lib/cart'
import { deliveryCostDkk } from '@/lib/business-info'
import { CHECKOUT_LIMITS, NAME_MAX_LENGTH } from '@/lib/orders/checkout-input'
import { Skeleton } from '@/components/ui/Skeleton'
import { Spinner } from '@/components/ui/Spinner'
import { WovenMark } from '@/components/ui/WovenMark'

const inputClassName =
  'w-full rounded-core bg-paper px-3.5 py-2.5 text-text shadow-soft ring-1 ring-line outline-none transition-shadow duration-300 ease-glide placeholder:text-text-muted/55 focus:ring-2 focus:ring-burgundy'

type CheckoutFormProps = {
  /** Flat home-delivery price from Site Settings; null when none is set (item 28). */
  deliveryPriceDkk?: number | null
  /** Products subtotal from which delivery is free; null when not set. */
  freeDeliveryAboveDkk?: number | null
  pickupAddress?: string | null
  pickupHours?: string | null
}

export function CheckoutForm({
  deliveryPriceDkk = null,
  freeDeliveryAboveDkk = null,
  pickupAddress = null,
  pickupHours = null,
}: CheckoutFormProps = {}) {
  const t = useTranslations('checkout')
  const tPrice = useTranslations('price')
  const locale = useLocale()
  const router = useRouter()
  const { items, clearCart, hydrated } = useCart()
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [shippingMethod, setShippingMethod] = useState<ShippingMethod>(SHIPPING_METHOD.PICKUP)
  const [street, setStreet] = useState('')
  const [city, setCity] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [pickupNotes, setPickupNotes] = useState('')
  const [privacyConsent, setPrivacyConsent] = useState(false)
  const [newsletterOptIn, setNewsletterOptIn] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [redirecting, setRedirecting] = useState(false)
  // Set when the server priced the order differently from the cart snapshot
  // (audit item 9): shown before moving on to the confirmation page.
  const [priceUpdate, setPriceUpdate] = useState<{ orderNumber: string; totalDkk: number } | null>(
    null,
  )

  if (!hydrated) {
    return (
      <div aria-busy="true" className="grid gap-8 lg:grid-cols-2">
        <div className="space-y-4 rounded-core bg-paper ring-1 ring-line/60 p-6">
          <Skeleton className="h-6 w-40" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
        <div className="space-y-4 rounded-core bg-paper ring-1 ring-line/60 p-6">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-6 w-full" />
        </div>
      </div>
    )
  }

  if (priceUpdate) {
    return (
      <div className="rounded-core bg-paper p-8 text-center ring-1 ring-line/60" role="status">
        <h2 className="text-lg font-semibold text-text">{t('priceUpdatedTitle')}</h2>
        <p className="mx-auto mt-3 max-w-md text-text-muted">
          {t('priceUpdatedMessage', { total: formatPriceDkk(priceUpdate.totalDkk) })}
        </p>
        <button
          type="button"
          onClick={() => {
            setRedirecting(true)
            router.push(
              `/checkout/confirmation?order=${encodeURIComponent(priceUpdate.orderNumber)}`,
            )
          }}
          className="mt-6 inline-flex items-center justify-center rounded-full bg-burgundy px-7 py-3 font-semibold text-cream shadow-soft transition-all duration-500 ease-glide hover:bg-burgundy-dark hover:shadow-lift"
        >
          {t('priceUpdatedContinue')}
        </button>
      </div>
    )
  }

  // After a successful order we clear the cart and navigate to the confirmation
  // page. Show a spinner during that transition so the empty-cart view below
  // never flashes between clearCart() and the route change.
  if (redirecting) {
    return (
      <div
        className="flex items-center justify-center rounded-core bg-paper ring-1 ring-line/60 p-12"
        aria-busy="true"
      >
        <Spinner className="h-8 w-8" />
      </div>
    )
  }

  if (!items.length) {
    return (
      <div className="rounded-core bg-paper ring-1 ring-line/60 p-8 text-center">
        <p className="text-lg text-text-muted">{t('emptyCart')}</p>
        <Link
          href="/cos"
          className="mt-4 inline-block text-burgundy underline hover:text-burgundy-dark"
        >
          {t('backToCart')}
        </Link>
      </div>
    )
  }

  const subtotal = cartSubtotal(items)
  const savings = cartSavings(items)
  // The server adds the same delivery price (createOrder); pickup is free.
  const shippingDkk = deliveryCostDkk(
    {
      deliveryPriceDkk: deliveryPriceDkk ?? undefined,
      freeDeliveryAboveDkk: freeDeliveryAboveDkk ?? undefined,
    },
    subtotal,
    shippingMethod === SHIPPING_METHOD.DELIVERY,
  )
  const expectedTotal = fromOre(toOre(subtotal) + toOre(shippingDkk))
  const showDeliveryLine = shippingMethod === SHIPPING_METHOD.DELIVERY && deliveryPriceDkk != null

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    const result = await submitCheckout(
      {
        firstName,
        lastName,
        email,
        phone,
        shippingMethod,
        address:
          shippingMethod === SHIPPING_METHOD.DELIVERY
            ? { street, city, postalCode }
            : undefined,
        pickupNotes: shippingMethod === SHIPPING_METHOD.PICKUP ? pickupNotes : undefined,
        privacyConsent,
        newsletterOptIn,
      },
      items,
      locale,
    )

    if (!result.ok) {
      const errorMessages: Record<string, string> = {
        empty_cart: t('errors.empty_cart'),
        missing_fields: t('errors.missing_fields'),
        missing_address: t('errors.missing_address'),
        invalid_email: t('errors.invalid_email'),
        privacy_consent_required: t('errors.privacy_consent_required'),
        invalid_input: t('errors.invalid_input'),
        invalid_name: t('errors.invalid_name'),
        invalid_address: t('errors.invalid_address'),
        invalid_postal_code: t('errors.invalid_postal_code'),
        invalid_notes: t('errors.invalid_notes'),
        invalid_characters: t('errors.invalid_characters'),
        unavailable_products: t('errors.unavailable_products'),
        server_error: t('errors.server_error'),
        bot_detected: t('errors.bot_detected'),
      }
      setError(errorMessages[result.error] ?? t('errors.server_error'))
      setSubmitting(false)
      return
    }

    // The order is placed. If the server's total differs from what the cart
    // showed (a promotion ended, a price changed), say so before redirecting.
    if (Math.abs(result.totalDkk - expectedTotal) >= 0.005) {
      clearCart()
      setPriceUpdate({ orderNumber: result.orderNumber, totalDkk: result.totalDkk })
      return
    }

    // Flip to the redirecting view first so clearing the cart can't flash the
    // empty-cart message during navigation.
    setRedirecting(true)
    clearCart()
    router.push(`/checkout/confirmation?order=${encodeURIComponent(result.orderNumber)}`)
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-8 lg:grid-cols-2">
      <div className="space-y-4 rounded-core bg-paper ring-1 ring-line/60 p-6">
        <h2 className="text-lg font-semibold text-text">{t('contactDetails')}</h2>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="firstName" className="mb-1 block text-sm font-medium text-text">
              {t('firstName')}
            </label>
            <input
              id="firstName"
              name="firstName"
              type="text"
              required
              autoComplete="given-name"
              maxLength={NAME_MAX_LENGTH}
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className={inputClassName}
            />
          </div>
          <div>
            <label htmlFor="lastName" className="mb-1 block text-sm font-medium text-text">
              {t('lastName')}
            </label>
            <input
              id="lastName"
              name="lastName"
              type="text"
              required
              autoComplete="family-name"
              maxLength={NAME_MAX_LENGTH}
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className={inputClassName}
            />
          </div>
        </div>

        <div>
          <label htmlFor="email" className="mb-1 block text-sm font-medium text-text">
            {t('email')}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClassName}
          />
        </div>

        <div>
          <label htmlFor="phone" className="mb-1 block text-sm font-medium text-text">
            {t('phone')}
          </label>
          <input
            id="phone"
            name="phone"
            type="tel"
            required
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className={inputClassName}
          />
        </div>

        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-medium text-text">{t('shippingMethod')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition ${
                shippingMethod === SHIPPING_METHOD.PICKUP
                  ? 'border-burgundy bg-burgundy/5 ring-1 ring-burgundy'
                  : 'border-line hover:border-burgundy/40'
              }`}
            >
              <input
                type="radio"
                name="shippingMethod"
                value={SHIPPING_METHOD.PICKUP}
                checked={shippingMethod === SHIPPING_METHOD.PICKUP}
                onChange={() => setShippingMethod(SHIPPING_METHOD.PICKUP)}
                className="mt-1 accent-burgundy"
              />
              <span>
                <span className="block font-medium text-text">{t('shippingPickup')}</span>
                <span className="mt-0.5 block text-sm text-text-muted">{t('shippingPickupHint')}</span>
              </span>
            </label>
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 transition ${
                shippingMethod === SHIPPING_METHOD.DELIVERY
                  ? 'border-burgundy bg-burgundy/5 ring-1 ring-burgundy'
                  : 'border-line hover:border-burgundy/40'
              }`}
            >
              <input
                type="radio"
                name="shippingMethod"
                value={SHIPPING_METHOD.DELIVERY}
                checked={shippingMethod === SHIPPING_METHOD.DELIVERY}
                onChange={() => setShippingMethod(SHIPPING_METHOD.DELIVERY)}
                className="mt-1 accent-burgundy"
              />
              <span>
                <span className="block font-medium text-text">{t('shippingDelivery')}</span>
                <span className="mt-0.5 block text-sm text-text-muted">
                  {t('shippingDeliveryHint')}
                  {deliveryPriceDkk != null && (
                    <span className="bh-nums block font-medium text-text">
                      {formatPriceDkk(deliveryPriceDkk)}
                      {freeDeliveryAboveDkk != null && (
                        <span className="block text-xs font-normal text-text-muted">
                          {t('freeDeliveryFrom', { amount: formatPriceDkk(freeDeliveryAboveDkk) })}
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        {shippingMethod === SHIPPING_METHOD.DELIVERY && (
          <div className="rounded-core space-y-4 bg-cream/50 p-4 ring-1 ring-line/70">
            <h3 className="text-sm font-semibold text-text">{t('deliveryAddress')}</h3>
            <div>
              <label htmlFor="street" className="mb-1 block text-sm font-medium text-text">
                {t('street')}
              </label>
              <input
                id="street"
                name="street"
                type="text"
                required
                autoComplete="street-address"
                maxLength={CHECKOUT_LIMITS.maxAddressLength}
                value={street}
                onChange={(e) => setStreet(e.target.value)}
                className={inputClassName}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="city" className="mb-1 block text-sm font-medium text-text">
                  {t('city')}
                </label>
                <input
                  id="city"
                  name="city"
                  type="text"
                  required
                  autoComplete="address-level2"
                  maxLength={CHECKOUT_LIMITS.maxCityLength}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className={inputClassName}
                />
              </div>
              <div>
                <label htmlFor="postalCode" className="mb-1 block text-sm font-medium text-text">
                  {t('postalCode')}
                </label>
                <input
                  id="postalCode"
                  name="postalCode"
                  type="text"
                  required
                  autoComplete="postal-code"
                  inputMode="numeric"
                  maxLength={7}
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  className={inputClassName}
                />
              </div>
            </div>
          </div>
        )}

        {shippingMethod === SHIPPING_METHOD.PICKUP && (
          <>
            <div>
              <label htmlFor="pickupNotes" className="mb-1 block text-sm font-medium text-text">
                {t('pickupNotes')}
              </label>
              <textarea
                id="pickupNotes"
                name="pickupNotes"
                rows={3}
                maxLength={CHECKOUT_LIMITS.maxNotesLength}
                value={pickupNotes}
                onChange={(e) => setPickupNotes(e.target.value)}
                placeholder={t('pickupNotesPlaceholder')}
                className={inputClassName}
              />
            </div>

            <p className="text-sm text-text-muted">{t('pickupInfo')}</p>
            {(pickupAddress || pickupHours) && (
              <dl className="space-y-1 text-sm text-text-muted">
                {pickupAddress && (
                  <div>
                    <dt className="inline font-medium text-text">{t('pickupAddress')}: </dt>
                    <dd className="inline whitespace-pre-line">{pickupAddress}</dd>
                  </div>
                )}
                {pickupHours && (
                  <div>
                    <dt className="inline font-medium text-text">{t('pickupHours')}: </dt>
                    <dd className="inline whitespace-pre-line">{pickupHours}</dd>
                  </div>
                )}
              </dl>
            )}
          </>
        )}

        {shippingMethod === SHIPPING_METHOD.DELIVERY && (
          <p className="text-sm text-text-muted">{t('deliveryInfo')}</p>
        )}

        <fieldset className="space-y-3">
          <legend className="sr-only">{t('consentsLegend')}</legend>
          <label className="flex cursor-pointer items-start gap-3 text-sm text-text">
            <input
              id="privacyConsent"
              name="privacyConsent"
              type="checkbox"
              required
              checked={privacyConsent}
              onChange={(e) => setPrivacyConsent(e.target.checked)}
              className="mt-0.5 accent-burgundy"
            />
            <span>
              {t('privacyConsent')} <span className="text-danger">*</span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3 text-sm text-text">
            <input
              id="newsletterOptIn"
              name="newsletterOptIn"
              type="checkbox"
              checked={newsletterOptIn}
              onChange={(e) => setNewsletterOptIn(e.target.checked)}
              className="mt-0.5 accent-burgundy"
            />
            <span>{t('newsletterOptIn')}</span>
          </label>
        </fieldset>

        {error && (
          <p className="rounded-core border-l-2 border-danger bg-danger/8 px-4 py-2.5 text-sm font-medium text-danger" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          // Not disabled until consent is ticked: native `required` validation
          // then points the customer at the box (audit item 37).
          disabled={submitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-burgundy py-3.5 font-semibold text-cream shadow-soft transition-all duration-500 ease-glide hover:bg-burgundy-dark hover:shadow-lift active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:shadow-soft disabled:active:scale-100"
        >
          {submitting && <Spinner className="h-4 w-4" />}
          {submitting ? t('submitting') : t('submitOrder')}
        </button>
      </div>

      <div className="rounded-core bg-paper ring-1 ring-line/60 p-6">
        <h2 className="mb-4 text-lg font-semibold text-text">{t('orderSummary')}</h2>
        <ul className="divide-y divide-line/70">
          {items.map((item) => {
            return (
              <li key={item.productId} className="flex items-center gap-3 py-3 text-sm">
                <span className="rounded-tag relative block h-10 w-10 shrink-0 overflow-hidden bg-paper-sunk ring-1 ring-line">
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl}
                      alt=""
                      fill
                      sizes="40px"
                      className="object-cover"
                    />
                  ) : (
                    <span className="flex h-full items-center justify-center text-wood-light" aria-hidden>
                      <WovenMark size={20} />
                    </span>
                  )}
                </span>
                <span className="min-w-0 flex-1 text-text">
                  {item.title} × {item.quantity}
                </span>
                <span className="bh-nums flex shrink-0 flex-col items-end font-medium text-burgundy">
                  {hasPromo(item) && (
                    <s className="text-xs font-normal text-text-muted/80 decoration-danger/50">
                      <span className="sr-only">{tPrice('originalPrice')} </span>
                      {formatPriceDkk(cartLineOriginalTotal(item))}
                    </s>
                  )}
                  <span>{formatPriceDkk(cartLineTotal(item))}</span>
                </span>
              </li>
            )
          })}
        </ul>
        {savings > 0 && (
          <div className="mt-4 flex justify-between border-t border-line pt-4 text-sm font-medium text-success">
            <span>{tPrice('youSave')}</span>
            <span className="bh-nums">{formatPriceDkk(savings)}</span>
          </div>
        )}
        {/* With a delivery price configured, a delivery order always shows the
            delivery line, also when the free-delivery threshold makes it 0 kr. */}
        {showDeliveryLine ? (
          <>
            <div className="mt-4 flex justify-between border-t border-line pt-4 text-sm">
              <span>{t('subtotal')}</span>
              <span className="bh-nums">{formatPriceDkk(subtotal)}</span>
            </div>
            <div className="mt-1 flex justify-between text-sm">
              <span>{t('shippingCost')}</span>
              <span className="bh-nums">
                {shippingDkk > 0 ? formatPriceDkk(shippingDkk) : t('deliveryFree')}
              </span>
            </div>
            <div className="mt-2 flex justify-between text-lg font-bold">
              <span>
                {t('total')}{' '}
                <span className="text-sm font-normal text-text-muted">{tPrice('inclVat')}</span>
              </span>
              <span className="bh-nums tracking-tight text-burgundy">
                {formatPriceDkk(expectedTotal)}
              </span>
            </div>
          </>
        ) : (
          <div className="mt-4 flex justify-between border-t border-line pt-4 text-lg font-bold">
            <span>
              {t('subtotal')}{' '}
              <span className="text-sm font-normal text-text-muted">{tPrice('inclVat')}</span>
            </span>
            <span className="bh-nums tracking-tight text-burgundy">{formatPriceDkk(subtotal)}</span>
          </div>
        )}
        <p className="mt-2 text-sm text-text-muted">{t('paymentLater')}</p>
      </div>
    </form>
  )
}
