import { getTranslations, setRequestLocale } from 'next-intl/server'

import { CheckoutForm } from '@/components/checkout/CheckoutForm'
import type { Locale } from '@/i18n/routing'
import { businessInfoFromSettings } from '@/lib/business-info'
import { getSiteSettings } from '@/lib/storefront'

type Props = {
  params: Promise<{ locale: string }>
}

export default async function CheckoutPage({ params }: Props) {
  const { locale } = await params
  setRequestLocale(locale as Locale)

  const [t, settings] = await Promise.all([getTranslations('checkout'), getSiteSettings()])
  const business = businessInfoFromSettings(settings)

  return (
    <div>
      <h1 className="mb-8 text-4xl font-bold text-text md:text-5xl">{t('title')}</h1>
      <CheckoutForm
        deliveryPriceDkk={business.deliveryPriceDkk ?? null}
        freeDeliveryAboveDkk={business.freeDeliveryAboveDkk ?? null}
        pickupAddress={business.pickupAddress ?? null}
        pickupHours={business.pickupHours ?? null}
      />
    </div>
  )
}
