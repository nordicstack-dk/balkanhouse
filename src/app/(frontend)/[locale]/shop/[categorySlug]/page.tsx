import type { Metadata } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'

import { ProductGridItems } from '@/components/products/ProductGrid'
import { InfiniteProducts } from '@/components/shop/InfiniteProducts'
import { assertLocale } from '@/i18n/locale-guard'
import { normalizePageParam, normalizeSearchParam } from '@/lib/search'
import { localeAlternates } from '@/lib/seo'
import {
  getActivePromotions,
  getCategoryBySlug,
  getCategorySlugs,
  getProductsPage,
} from '@/lib/storefront'

type Props = {
  params: Promise<{ locale: string; categorySlug: string }>
  // Raw URL values: a repeated param arrives as an array (security review INPUT-2).
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>
}

// This page reads searchParams (?q=, ?page=) so it renders per request;
// the tagged storefront cache underneath keeps it fast. Search bar and
// category nav live in the persistent shop layout.

export async function generateMetadata({ params }: Pick<Props, 'params'>): Promise<Metadata> {
  const { locale: rawLocale, categorySlug } = await params
  const locale = assertLocale(rawLocale)
  const category = await getCategoryBySlug(categorySlug, locale)
  if (!category) return {}
  const slugs = await getCategorySlugs(category.id)
  const paths = Object.fromEntries(
    Object.entries(slugs).map(([l, s]) => [l, `/shop/${encodeURIComponent(s as string)}`]),
  )
  return { title: category.name, alternates: localeAlternates(paths, locale) }
}

export default async function CategoryShopPage({ params, searchParams }: Props) {
  const { locale: rawLocale, categorySlug } = await params
  const { q: rawQuery, page: pageParam } = await searchParams
  const q = normalizeSearchParam(rawQuery)
  const locale = assertLocale(rawLocale)
  setRequestLocale(locale)

  const requestedPage = normalizePageParam(pageParam)

  const category = await getCategoryBySlug(categorySlug, locale)
  if (!category) notFound()

  // One page per render (audit F20): bounds the work regardless of how many
  // products the category holds. The endless scroll (InfiniteProducts) fetches
  // the following pages from the browser; `?page=N` still renders page N for
  // visitors without JavaScript and for crawlers.
  const [t, productsPage, promotions] = await Promise.all([
    getTranslations('shop'),
    getProductsPage({
      locale,
      categoryId: category.id,
      search: q,
      page: requestedPage,
    }),
    getActivePromotions(),
  ])
  const { docs: products, page, totalPages } = productsPage
  const listKey = [locale, categorySlug, q ?? '', page].join('|')

  return (
    <div>
      {q && (
        <p className="mb-4 text-sm text-text-muted">{t('resultsFor', { query: q })}</p>
      )}
      {products.length ? (
        // Keyed by the list's identity: every category renders through this same
        // component, and one must not inherit the pages loaded for another.
        <InfiniteProducts
          key={listKey}
          listKey={listKey}
          basePath={`/shop/${categorySlug}`}
          categorySlug={categorySlug}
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
