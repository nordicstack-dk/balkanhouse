import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'

import { ProductGridItems } from '@/components/products/ProductGrid'
import { InfiniteProducts } from '@/components/shop/InfiniteProducts'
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
//
// The list is an endless scroll (InfiniteProducts): this renders one page and
// the browser fetches the following ones. `?page=N` still renders page N, as
// the no-JavaScript and crawler path through the catalogue.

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
  const listKey = [locale, '', q ?? '', page].join('|')

  return (
    <div>
      {q && (
        <p className="mb-4 text-sm text-text-muted">{t('resultsFor', { query: q })}</p>
      )}
      {products.length ? (
        // Keyed by the list's identity: a new search must not inherit the pages
        // loaded for the previous one.
        <InfiniteProducts
          key={listKey}
          listKey={listKey}
          basePath="/shop"
          query={q}
          startPage={page}
          nextPage={page < totalPages ? page + 1 : null}
        >
          <ProductGridItems products={products} promotions={promotions} />
        </InfiniteProducts>
      ) : (
        <p className="text-text-muted">{t('noProducts')}</p>
      )}
    </div>
  )
}
