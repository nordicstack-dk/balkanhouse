import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'

import { ProductGrid } from '@/components/products/ProductGrid'
import { Pagination } from '@/components/shop/Pagination'
import { assertLocale } from '@/i18n/locale-guard'
import { normalizePageParam, normalizeSearchParam } from '@/lib/search'
import { localeAlternates } from '@/lib/seo'
import {
  getActivePromotions,
  getProductsPage,
} from '@/lib/storefront'

type Props = {
  params: Promise<{ locale: string }>
  // Raw URL values: a repeated param arrives as an array (security review INPUT-2).
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>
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
  const { q: rawQuery, page: pageParam } = await searchParams
  const q = normalizeSearchParam(rawQuery)
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)

  const requestedPage = normalizePageParam(pageParam)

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
