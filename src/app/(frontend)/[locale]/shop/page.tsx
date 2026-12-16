import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'

import { ProductGrid } from '@/components/products/ProductGrid'
import { Pagination } from '@/components/shop/Pagination'
import { assertLocale } from '@/i18n/locale-guard'
import { localeAlternates } from '@/lib/seo'
import {
  getActivePromotions,
  getProductsPage,
} from '@/lib/storefront'

type Props = {
  params: Promise<{ locale: string }>
  searchParams: Promise<{ q?: string; page?: string }>
}

// This page reads searchParams (?q=, ?page=) so it renders per request;
// the tagged storefront cache underneath keeps it fast. Search bar and
// category nav live in the persistent shop layout.

export async function generateMetadata({ params }: Pick<Props, 'params'>): Promise<Metadata> {
  const locale = assertLocale((await params).locale)
  const t = await getTranslations({ locale, namespace: 'shop' })
  return { title: t('title'), alternates: localeAlternates('/shop', locale) }
}

export default async function ShopPage({ params, searchParams }: Props) {
  const { locale: rawLocale } = await params
  const { q, page: pageParam } = await searchParams
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)

  const requestedPage = Math.max(1, parseInt(pageParam ?? '1', 10) || 1)

  const [t, productsPage, promotions] = await Promise.all([
    getTranslations('shop'),
    getProductsPage({ locale, search: q, page: requestedPage }),
    getActivePromotions(),
  ])
  const { docs: products, page, totalPages } = productsPage

  return (
    <div>
      {q && (
        <p className="mb-4 text-sm text-text-muted">{t('resultsFor', { query: q })}</p>
      )}
      {products.length ? (
        <>
          <ProductGrid products={products} promotions={promotions} />
          <Pagination page={page} totalPages={totalPages} query={q} />
        </>
      ) : (
        <p className="text-text-muted">{t('noProducts')}</p>
      )}
    </div>
  )
}
