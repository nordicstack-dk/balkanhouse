import type { Metadata } from 'next'
import Image from 'next/image'
import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'

import { AddToCartButton } from '@/components/products/AddToCartButton'
import { AllergenList } from '@/components/products/AllergenList'
import { UnitPriceLine, hasUnitPriceLine } from '@/components/products/UnitPriceLine'
import { ProductCard } from '@/components/products/ProductCard'
import { ProductCarousel } from '@/components/products/ProductCarousel'
import { PromoBadge } from '@/components/products/PromoBadge'
import { StockBadge } from '@/components/products/StockBadge'
import { RichText } from '@/components/ui/RichText'
import { WovenMark } from '@/components/ui/WovenMark'
import { assertLocale } from '@/i18n/locale-guard'
import type { AllergenEU } from '@/lib/contracts'
import { applyPromo, decodeProductSlug, formatPriceDkk } from '@/lib/pricing'
import {
  getActivePromotions,
  getProductBySku,
  getRelatedProductsByKeyword,
} from '@/lib/storefront'
import { getPromoPercentForProduct } from '@/lib/promotions'
import { getProductImageAlt, getProductImageUrl, toCartProduct } from '@/lib/product-utils'
import { localeAlternates, localeUrl } from '@/lib/seo'
import { STOCK_STATUS } from '@/lib/contracts'

type Props = {
  params: Promise<{ locale: string; slug: string }>
}

// Rendered per request (see `connection()` below), not cached as a whole page:
// the "Storefront caching" switch in Site Settings must be able to turn caching
// off at runtime, and Next cannot switch a time-cached page to live rendering
// after the build. With the switch on, the data still comes from the tagged
// storefront cache, so a render asks the database nothing.

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale: rawLocale, slug } = await params
  const locale = assertLocale(rawLocale)
  const product = await getProductBySku(decodeProductSlug(slug), locale)
  if (!product) return {}
  const imageUrl = getProductImageUrl(product)
  const path = `/produs/${encodeURIComponent(product.sku)}`
  return {
    title: product.title,
    alternates: localeAlternates(path, locale),
    openGraph: {
      title: product.title,
      url: localeUrl(path, locale),
      type: 'website',
      ...(imageUrl ? { images: [{ url: imageUrl }] } : {}),
    },
  }
}

const SCHEMA_AVAILABILITY: Record<string, string> = {
  [STOCK_STATUS.IN]: 'https://schema.org/InStock',
  [STOCK_STATUS.LOW]: 'https://schema.org/LimitedAvailability',
  [STOCK_STATUS.OUT]: 'https://schema.org/OutOfStock',
}

export default async function ProductPage({ params }: Props) {
  const { locale: rawLocale, slug } = await params
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)
  await connection()

  const sku = decodeProductSlug(slug)
  const [product, promotions, t, tUnit, tPrice] = await Promise.all([
    getProductBySku(sku, locale),
    getActivePromotions(),
    getTranslations('product'),
    getTranslations('unit'),
    getTranslations('price'),
  ])
  if (!product) notFound()

  const relatedProducts = await getRelatedProductsByKeyword(
    product.keyword,
    product.id,
    locale,
  )

  const promoPercent = getPromoPercentForProduct(product.id, promotions)
  const finalPrice = applyPromo(product.priceDkk, promoPercent)
  const imageUrl = getProductImageUrl(product)

  // Product structured data for search results (audit item 31). '<' is
  // escaped so a product title can never close the script element.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    sku: product.sku,
    ...(imageUrl ? { image: [imageUrl] } : {}),
    ...(product.countryOfOrigin ? { countryOfOrigin: product.countryOfOrigin } : {}),
    offers: {
      '@type': 'Offer',
      url: localeUrl(`/produs/${encodeURIComponent(product.sku)}`, locale),
      priceCurrency: 'DKK',
      price: finalPrice.toFixed(2),
      availability: SCHEMA_AVAILABILITY[product.stockStatus ?? ''] ?? 'https://schema.org/InStock',
    },
  }

  return (
    <div className="space-y-16">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      <div className="grid gap-8 md:grid-cols-2 md:gap-12">
        {/* Double bezel: the photo sits in a wood-toned tray, framed like goods
            on a market counter rather than floating on the page. */}
        <div className="rounded-shell bg-gradient-to-b from-wood-light/40 to-wood/20 p-1.5 shadow-lift">
          <div className="rounded-core relative aspect-square overflow-hidden bg-paper-sunk">
            {imageUrl ? (
              <Image
                src={imageUrl}
                alt={getProductImageAlt(product)}
                fill
                className="object-cover"
                sizes="(max-width: 768px) 100vw, 576px"
                priority
              />
            ) : (
              <div className="flex h-full items-center justify-center text-wood-light" aria-hidden>
                <WovenMark size={96} />
              </div>
            )}
          </div>
        </div>

        <div className="space-y-6">
          <div>
            <h1 className="text-4xl font-bold text-text md:text-5xl">{product.title}</h1>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <StockBadge status={product.stockStatus} />
              {promoPercent != null && promoPercent > 0 && (
                <PromoBadge percent={promoPercent} />
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-2.5">
              {promoPercent != null && promoPercent > 0 && (
                <span className="bh-nums text-lg text-text-muted/80 line-through decoration-danger/50">
                  {formatPriceDkk(product.priceDkk)}
                </span>
              )}
              <span className="bh-nums text-3xl font-bold tracking-tight text-burgundy md:text-4xl">
                {formatPriceDkk(finalPrice)}
              </span>
              {!hasUnitPriceLine(product) && (
                <span className="text-sm text-text-muted">/ {tUnit(product.unit)}</span>
              )}
            </div>
            <UnitPriceLine
              product={product}
              priceDkk={finalPrice}
              className="bh-nums block text-sm text-text-muted"
            />
            {/* Consumer prices must state that VAT is included (item 28). */}
            <span className="block text-sm text-text-muted">{tPrice('inclVat')}</span>
          </div>

          <AddToCartButton product={toCartProduct(product)} promoPercent={promoPercent} />

          {product.countryOfOrigin && (
            <p className="text-sm text-text-muted">
              <span className="font-medium">{t('origin')}:</span> {product.countryOfOrigin}
            </p>
          )}

          {product.ingredients && (
            <section>
              <h2 className="mb-2.5 font-sans text-base font-semibold tracking-normal text-text">{t('ingredients')}</h2>
              <p className="text-text-muted">{product.ingredients}</p>
            </section>
          )}

          {product.allergens && product.allergens.length > 0 && (
            <section>
              <h2 className="mb-2.5 font-sans text-base font-semibold tracking-normal text-text">{t('allergens')}</h2>
              <AllergenList allergens={product.allergens as AllergenEU[]} />
            </section>
          )}

          {product.description && (
            <section>
              <h2 className="mb-2.5 font-sans text-base font-semibold tracking-normal text-text">{t('description')}</h2>
              <RichText content={product.description} />
            </section>
          )}
        </div>
      </div>

      {relatedProducts.length > 0 && (
        <ProductCarousel title={t('relatedProducts')}>
          {relatedProducts.map((relatedProduct) => (
            <ProductCard
              key={relatedProduct.id}
              product={relatedProduct}
              promoPercent={getPromoPercentForProduct(relatedProduct.id, promotions)}
            />
          ))}
        </ProductCarousel>
      )}
    </div>
  )
}
