import { unstable_cache } from 'next/cache'
import type { Where } from 'payload'
import { cache } from 'react'

import type { Locale } from '@/i18n/routing'
import { PUBLISHED_STOCK_STATUSES, STOCK_STATUS } from '@/lib/contracts'
import type { About, Category, Contact, Faq, Media, Product, Promotion, Setting } from '@/payload-types'

import { getPayloadClient } from './payload'
import { isPromotionActive, sortPromotions } from './promotions'
import { isCatalogCacheEnabled, type StorefrontCacheTag } from './revalidate-storefront'
import { matchesSearch } from './search'
import { searchProductIds } from './search-db'

export type ProductWithRelations = Product & {
  category?: Category | null
  images?: Media[] | null
}

// Collection hooks call revalidateTag on every CMS change (see src/lib/revalidate-storefront.ts),
// so this TTL is only a fallback; promotions still activate/expire within this window.
const REVALIDATE_SECONDS = 300

/**
 * The "Storefront caching" switch in Site Settings, read once per request. The
 * settings doc itself always comes from the cache (its 'pages' tag is expired
 * the moment the switch is saved), so asking costs no database query.
 */
const catalogCacheEnabled = cache(async () => isCatalogCacheEnabled(await getSiteSettings()))

/** Rows already asked for during this request, used while the cache is off. */
const requestMemo = cache(() => new Map<string, Promise<unknown>>())

/**
 * Every catalogue read (products, categories, promotions) goes through here.
 *
 * Switch on: the tagged cache, as before. Switch off: straight to the database
 * on every request, so the storefront shows what the database holds right now,
 * including rows changed outside the admin panel. The pages that show
 * catalogue data render per request for the same reason (they call
 * `connection()`); a page cached as a whole would keep serving old data
 * whatever this function did.
 *
 * With the cache off a request still asks for the same rows only once:
 * generateMetadata and the page, or a layout and its page, share the result.
 */
async function catalogQuery<T>(
  keyParts: string[],
  tags: StorefrontCacheTag[],
  fetcher: () => Promise<T>,
): Promise<T> {
  if (await catalogCacheEnabled()) {
    return unstable_cache(fetcher, keyParts, { revalidate: REVALIDATE_SECONDS, tags })()
  }
  const memo = requestMemo()
  const key = keyParts.join('\u0000')
  let pending = memo.get(key) as Promise<T> | undefined
  if (!pending) {
    pending = fetcher()
    memo.set(key, pending)
  }
  return pending
}

export const SHOP_PAGE_SIZE = 24

/**
 * A product is published only when its stock status is one of the selling ones.
 * "Ascuns" — or an empty status on a row imported before that option existed —
 * keeps it off the storefront entirely: not listed, not searchable, not offered
 * as a related product, and not orderable (see create-order.ts).
 *
 * Every product query on the storefront must carry this. Two places cannot use
 * a `Where`: the promotions query populates products through a nested
 * relationship, so getPromotedProducts filters those in JS, and the raw SQL in
 * search-db.ts has its own copy of the clause.
 */
export const PUBLISHED: Where = { stockStatus: { in: PUBLISHED_STOCK_STATUSES } }

/** Narrow `where` for a product query, always AND-ed with the published filter. */
function publishedWhere(...clauses: Where[]): Where {
  return { and: [PUBLISHED, ...clauses] }
}

export async function getCategories(locale: Locale): Promise<Category[]> {
  return catalogQuery(
    ['storefront', 'categories', locale],
    ['categories'],
    async () => {
      const payload = await getPayloadClient()
      const result = await payload.find({
        collection: 'categories',
        locale,
        limit: 100,
        sort: 'name',
        depth: 1,
      })
      return result.docs
    },
  )
}

export async function getCategoryBySlug(
  slug: string,
  locale: Locale,
): Promise<Category | null> {
  return catalogQuery(
    ['storefront', 'category', slug, locale],
    ['categories'],
    async () => {
      const payload = await getPayloadClient()
      const result = await payload.find({
        collection: 'categories',
        locale,
        where: { slug: { equals: slug } },
        limit: 1,
        depth: 1,
      })
      return result.docs[0] ?? null
    },
  )
}

function cachedCatalog(options: {
  locale: Locale
  categoryId?: number
  limit?: number
}): Promise<ProductWithRelations[]> {
  return catalogQuery(
    [
      'storefront',
      'products',
      options.locale,
      String(options.categoryId ?? 'all'),
      String(options.limit ?? 'unbounded'),
    ],
    ['products'],
    () => fetchProducts(options),
  )
}

/** Load full product docs (with relations) for the given IDs, preserving order. */
async function loadProductsByIds(
  locale: Locale,
  ids: number[],
): Promise<ProductWithRelations[]> {
  if (!ids.length) return []
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'products',
    locale,
    // Belt and braces: the ids already come from a published-only search, but
    // this is the shared loader for every id-driven path.
    where: publishedWhere({ id: { in: ids } }),
    depth: 1,
    limit: ids.length,
    pagination: false,
  })
  const byId = new Map((result.docs as ProductWithRelations[]).map((d) => [d.id, d]))
  return ids.map((id) => byId.get(id)).filter(Boolean) as ProductWithRelations[]
}

async function fetchProducts(options: {
  locale: Locale
  categoryId?: number
  limit?: number
}): Promise<ProductWithRelations[]> {
  const payload = await getPayloadClient()
  const where = publishedWhere(
    ...(options.categoryId ? [{ category: { equals: options.categoryId } }] : []),
  )

  const result = await payload.find({
    collection: 'products',
    locale: options.locale,
    where,
    // No explicit limit -> fetch the entire catalog in one query, so the
    // cached list (and search over it) is always complete regardless of size.
    ...(options.limit ? { limit: options.limit } : { pagination: false, limit: 0 }),
    depth: 1,
    sort: 'title',
  })

  return result.docs as ProductWithRelations[]
}

export type ProductListPage = {
  docs: ProductWithRelations[]
  page: number
  totalPages: number
}

export async function getProductsPage(options: {
  locale: Locale
  categoryId?: number
  search?: string
  page?: number
}): Promise<ProductListPage> {
  const search = options.search?.trim()
  const page = Math.max(1, Math.floor(options.page ?? 1))

  if (search) {
    // Diacritic-insensitive + typo-tolerant search, paginated at the database.
    try {
      const { ids, total } = await searchProductIds(options.locale, {
        search,
        categoryId: options.categoryId,
        limit: SHOP_PAGE_SIZE,
        offset: (page - 1) * SHOP_PAGE_SIZE,
      })
      return {
        docs: await loadProductsByIds(options.locale, ids),
        page,
        totalPages: Math.max(1, Math.ceil(total / SHOP_PAGE_SIZE)),
      }
    } catch (err) {
      console.warn(
        '[search] DB search unavailable, using in-memory fallback:',
        err instanceof Error ? err.message : err,
      )
      const base = await cachedCatalog({ locale: options.locale, categoryId: options.categoryId })
      const filtered = base.filter((product) => matchesSearch(product.title, search))
      return {
        docs: filtered.slice((page - 1) * SHOP_PAGE_SIZE, page * SHOP_PAGE_SIZE),
        page,
        totalPages: Math.max(1, Math.ceil(filtered.length / SHOP_PAGE_SIZE)),
      }
    }
  }

  return catalogQuery(
    [
      'storefront',
      'products-page',
      options.locale,
      String(options.categoryId ?? 'all'),
      String(page),
    ],
    ['products'],
    () => fetchProductsPage({ ...options, page }),
  )
}

async function fetchProductsPage(options: {
  locale: Locale
  categoryId?: number
  page: number
}): Promise<ProductListPage> {
  const payload = await getPayloadClient()
  const where = publishedWhere(
    ...(options.categoryId ? [{ category: { equals: options.categoryId } }] : []),
  )

  const result = await payload.find({
    collection: 'products',
    locale: options.locale,
    where,
    limit: SHOP_PAGE_SIZE,
    page: options.page,
    depth: 1,
    sort: 'title',
  })

  return {
    docs: result.docs as ProductWithRelations[],
    page: result.page ?? options.page,
    totalPages: result.totalPages ?? 1,
  }
}

export async function getProductBySku(
  sku: string,
  locale: Locale,
): Promise<ProductWithRelations | null> {
  return catalogQuery(
    ['storefront', 'product', sku, locale],
    ['products'],
    async () => {
      const payload = await getPayloadClient()
      const result = await payload.find({
        collection: 'products',
        locale,
        // Unpublished -> null -> the page calls notFound(), so a guessed
        // /produs/<SKU> URL 404s rather than leaking a hidden product.
        where: publishedWhere({ sku: { equals: sku } }),
        limit: 1,
        depth: 1,
      })
      return (result.docs[0] as ProductWithRelations) ?? null
    },
  )
}

/**
 * Other products that share the same related-products keyword (excluding the
 * current product). Empty keyword or no matches → empty list.
 */
export async function getRelatedProductsByKeyword(
  keyword: string | null | undefined,
  excludeProductId: number,
  locale: Locale,
  limit = 8,
): Promise<ProductWithRelations[]> {
  const normalized = keyword?.trim().toLowerCase()
  if (!normalized) return []

  return catalogQuery(
    ['storefront', 'related', normalized, String(excludeProductId), locale, String(limit)],
    ['products'],
    async () => {
      const payload = await getPayloadClient()
      const result = await payload.find({
        collection: 'products',
        locale,
        where: publishedWhere(
          { keyword: { equals: normalized } },
          { id: { not_equals: excludeProductId } },
          { stockStatus: { not_equals: STOCK_STATUS.OUT } },
        ),
        limit,
        depth: 1,
        sort: 'title',
      })
      return result.docs as ProductWithRelations[]
    },
  )
}

/**
 * Promotions that have not ended, including upcoming ones, cached. Whether one
 * is live is decided per request in getActivePromotions, so a promotion starts
 * and ends on time regardless of when this cache was filled (audit item 8).
 * The two-day margin on endDate only trims long-finished rows from the query;
 * the exact day check happens per request.
 */
async function getCurrentAndUpcomingPromotions(): Promise<Promotion[]> {
  return catalogQuery(
    ['storefront', 'promotions', 'v2'],
    ['promotions'],
    async () => {
      const payload = await getPayloadClient()
      const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()

      const result = await payload.find({
        collection: 'promotions',
        where: { endDate: { greater_than_equal: cutoff } },
        // depth 2 is required here: promotion -> product -> images must all be
        // populated so the homepage carousel can render product cards with images.
        // No limit (was 50) and a stable order (audit item 8).
        pagination: false,
        sort: ['-percentOff', 'id'],
        depth: 2,
      })

      return result.docs
    },
  )
}

/** Promotions live right now (Copenhagen calendar days), highest discount first. */
export async function getActivePromotions(now: Date = new Date()): Promise<Promotion[]> {
  const promotions = await getCurrentAndUpcomingPromotions()
  return sortPromotions(promotions.filter((promotion) => isPromotionActive(promotion, now)))
}

/**
 * Fetch a Payload global with graceful degradation. If the underlying table is
 * missing (e.g. the schema hasn't been pushed to this database yet) or the DB is
 * momentarily unavailable, return an empty fallback doc instead of throwing, so
 * the storefront still renders (pages fall back to bundled translations). The
 * error is not cached, so it recovers automatically once the DB is ready — this
 * also keeps `next build` prerendering from failing on a fresh database.
 */
async function loadGlobalCached<T>(
  cacheKey: string[],
  fetcher: () => Promise<T>,
  fallback: T,
  label: string,
): Promise<T> {
  try {
    return await unstable_cache(fetcher, cacheKey, {
      revalidate: REVALIDATE_SECONDS,
      tags: ['pages'],
    })()
  } catch (err) {
    console.warn(
      `[storefront] "${label}" global unavailable, using fallback:`,
      err instanceof Error ? err.message : err,
    )
    return fallback
  }
}

/**
 * Static-page content stored in Payload globals. These are localized, so each
 * language can have its own copy. Cached under the shared 'pages' tag, which the
 * global afterChange hooks invalidate on every edit.
 */
/**
 * Slugs and SKUs for the sitemap (audit item 31): published products only,
 * and categories by their default-locale slug (the URL segment the shop uses).
 */
export async function getSitemapData(): Promise<{
  products: { sku: string; updatedAt?: string }[]
  categories: { slugs: Partial<Record<Locale, string>>; updatedAt?: string }[]
}> {
  return catalogQuery(
    ['storefront', 'sitemap'],
    ['products', 'categories'],
    async () => {
      const payload = await getPayloadClient()
      const [products, categories] = await Promise.all([
        payload.find({
          collection: 'products',
          where: PUBLISHED,
          pagination: false,
          depth: 0,
          select: { sku: true, updatedAt: true },
        }),
        payload.find({
          collection: 'categories',
          // Slugs are localized: every language's URL segment.
          locale: 'all',
          pagination: false,
          depth: 0,
          select: { slug: true, updatedAt: true },
        }),
      ])
      return {
        products: products.docs
          .filter((p) => typeof p.sku === 'string' && p.sku)
          .map((p) => ({ sku: p.sku as string, updatedAt: p.updatedAt })),
        categories: categories.docs
          .map((c) => ({
            slugs: localizedValues((c as { slug?: unknown }).slug),
            updatedAt: c.updatedAt,
          }))
          .filter((c) => Boolean(c.slugs.ro)),
      }
    },
  )
}

/** `{ ro, da, en }` from a locale:'all' field, ignoring empty values. */
function localizedValues(value: unknown): Partial<Record<Locale, string>> {
  const out: Partial<Record<Locale, string>> = {}
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string' && v) out[k as Locale] = v
    }
  } else if (typeof value === 'string' && value) {
    out.ro = value
  }
  return out
}

/** Every language's slug for one category, for its hreflang alternates. */
export async function getCategorySlugs(categoryId: number): Promise<Partial<Record<Locale, string>>> {
  return catalogQuery(
    ['storefront', 'category-slugs', String(categoryId)],
    ['categories'],
    async () => {
      const payload = await getPayloadClient()
      const doc = await payload.findByID({
        collection: 'categories',
        id: categoryId,
        locale: 'all',
        depth: 0,
        select: { slug: true },
      })
      return localizedValues((doc as { slug?: unknown }).slug)
    },
  )
}

export async function getAboutContent(locale: Locale): Promise<About> {
  return loadGlobalCached(
    ['storefront', 'about', locale],
    async () => {
      const payload = await getPayloadClient()
      return payload.findGlobal({ slug: 'about', locale, depth: 0 })
    },
    { id: 0 } as About,
    'about',
  )
}

export async function getFaqContent(locale: Locale): Promise<Faq> {
  return loadGlobalCached(
    ['storefront', 'faq', locale],
    async () => {
      const payload = await getPayloadClient()
      return payload.findGlobal({ slug: 'faq', locale, depth: 0 })
    },
    { id: 0 } as Faq,
    'faq',
  )
}

/**
 * Site-wide settings (support email/phone). Not localized, so no locale needed.
 * Cached under the shared 'pages' tag, invalidated by the global's afterChange hook.
 */
export async function getSiteSettings(): Promise<Setting> {
  return loadGlobalCached(
    ['storefront', 'settings'],
    async () => {
      const payload = await getPayloadClient()
      return payload.findGlobal({ slug: 'settings', depth: 0 })
    },
    { id: 0, email: null, phone: null } as Setting,
    'settings',
  )
}

export async function getContactContent(locale: Locale): Promise<Contact> {
  return loadGlobalCached(
    ['storefront', 'contact', locale],
    async () => {
      const payload = await getPayloadClient()
      return payload.findGlobal({ slug: 'contact', locale, depth: 0 })
    },
    { id: 0 } as Contact,
    'contact',
  )
}

export { getPromoPercentForProduct, getPromotedProducts } from './promotions'
