import type { Metadata } from 'next'
import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'

import { ProductGrid } from '@/components/products/ProductGrid'
import { assertLocale } from '@/i18n/locale-guard'
import { getActivePromotions } from '@/lib/storefront'
import { getPromotedProducts, OFFERS_SLUG } from '@/lib/promotions'
import { localeAlternates } from '@/lib/seo'

type Props = {
  params: Promise<{ locale: string }>
}

// Static segment, so it takes precedence over /shop/[categorySlug]. Renders
// inside the shop layout like any category, reusing its search bar and sidebar.
//
// Rendered per request (see `connection()` below), not cached as a whole page:
// the "Storefront caching" switch in Site Settings must be able to turn caching
// off at runtime, and Next cannot switch a time-cached page to live rendering
// after the build. With the switch on, the data still comes from the tagged
// storefront cache, so a render asks the database nothing.

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = assertLocale((await params).locale)
  const t = await getTranslations({ locale, namespace: 'shop' })
  return { title: t('offers'), alternates: localeAlternates(`/shop/${OFFERS_SLUG}`, locale) }
}

export default async function OffersPage({ params }: Props) {
  const { locale: rawLocale } = await params
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)
  await connection()

  const [t, promotions] = await Promise.all([getTranslations('shop'), getActivePromotions()])

  // Already deduped across overlapping promotions, and populated to depth 2 by
  // getActivePromotions, so the cards have their images.
  const products = getPromotedProducts(promotions)

  if (!products.length) {
    return <p className="text-text-muted">{t('noProducts')}</p>
  }

  // No pagination: the set is bounded by what the promotions actually link,
  // which is a curated list rather than the whole catalogue.
  return <ProductGrid products={products} promotions={promotions} />
}
