import type { Metadata } from 'next'
import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'

import { FeaturedCategories } from '@/components/home/FeaturedCategories'
import { Hero } from '@/components/home/Hero'
import { ProductCard } from '@/components/products/ProductCard'
import { ProductCarousel } from '@/components/products/ProductCarousel'
import { assertLocale } from '@/i18n/locale-guard'
import { localeAlternates } from '@/lib/seo'
import {
  getActivePromotions,
  getCategories,
} from '@/lib/storefront'
import { getPromoPercentForProduct, getPromotedProducts } from '@/lib/promotions'

type Props = {
  params: Promise<{ locale: string }>
}

// Rendered per request (see `connection()` below), not cached as a whole page:
// the "Storefront caching" switch in Site Settings must be able to turn caching
// off at runtime, and Next cannot switch a time-cached page to live rendering
// after the build. With the switch on, the data still comes from the tagged
// storefront cache, so a render asks the database nothing.

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = assertLocale((await params).locale)
  const t = await getTranslations({ locale, namespace: 'meta' })
  // Absolute, so the home title is not suffixed by the layout template.
  return { title: { absolute: t('title') }, alternates: localeAlternates('', locale) }
}

export default async function HomePage({ params }: Props) {
  const { locale: rawLocale } = await params
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)
  await connection()

  const [categories, promotions, t] = await Promise.all([
    getCategories(locale),
    getActivePromotions(),
    getTranslations('home'),
  ])
  const promotedProducts = getPromotedProducts(promotions)

  return (
    <div>
      <Hero />
      {promotedProducts.length > 0 && (
        <ProductCarousel title={t('promotionsTitle')}>
          {promotedProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              promoPercent={getPromoPercentForProduct(product.id, promotions)}
            />
          ))}
        </ProductCarousel>
      )}
      <FeaturedCategories categories={categories} />
    </div>
  )
}
