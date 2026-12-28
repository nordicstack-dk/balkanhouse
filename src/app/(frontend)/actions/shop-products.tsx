'use server'

import type { ReactNode } from 'react'
import { hasLocale } from 'next-intl'
import { setRequestLocale } from 'next-intl/server'

import { ProductGridItems } from '@/components/products/ProductGrid'
import { routing } from '@/i18n/routing'
import { normalizePageParam, normalizeSearchParam } from '@/lib/search'
import { getActivePromotions, getCategoryBySlug, getProductsPage } from '@/lib/storefront'

export type ProductBatchRequest = {
  locale: string
  /** The category's URL segment as the page received it; omitted on /shop. */
  categorySlug?: string
  q?: string
  page: number
}

export type ProductBatch = {
  /** Server-rendered product cards, ready to drop into the grid. */
  items: ReactNode
  /** The page to ask for next, or null once the list is complete. */
  nextPage: number | null
}

/** Longer than any real slug; keeps junk out of the category lookup's cache key. */
const MAX_SLUG_LENGTH = 200

/**
 * One more page of the shop's product list, for the endless scroll.
 *
 * Returns rendered cards rather than product documents: the cards stay server
 * components, and a product's unused fields never reach the browser.
 *
 * A Server Action is a public endpoint, so every argument is treated as
 * untrusted and bounded exactly like the page's own URL parameters (security
 * review INPUT-2). Anything malformed gets an empty, final batch.
 */
export async function loadProductBatch(request: ProductBatchRequest): Promise<ProductBatch> {
  const end: ProductBatch = { items: null, nextPage: null }

  const input: Record<string, unknown> =
    request && typeof request === 'object' ? (request as Record<string, unknown>) : {}

  const locale = input.locale
  if (typeof locale !== 'string' || !hasLocale(routing.locales, locale)) return end
  // The cards translate their labels; an action has no [locale] layout above it
  // to set this.
  setRequestLocale(locale)

  const requestedPage = normalizePageParam(
    typeof input.page === 'number' ? String(input.page) : input.page,
  )
  const q = normalizeSearchParam(input.q)

  let categoryId: number | undefined
  if (input.categorySlug !== undefined) {
    const slug = input.categorySlug
    if (typeof slug !== 'string' || !slug || slug.length > MAX_SLUG_LENGTH) return end
    const category = await getCategoryBySlug(slug, locale)
    if (!category) return end
    categoryId = category.id
  }

  const [productsPage, promotions] = await Promise.all([
    getProductsPage({ locale, categoryId, search: q, page: requestedPage }),
    getActivePromotions(),
  ])
  const { docs: products, page, totalPages } = productsPage
  if (!products.length) return end

  return {
    items: <ProductGridItems products={products} promotions={promotions} />,
    nextPage: page < totalPages ? page + 1 : null,
  }
}
