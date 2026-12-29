import { revalidateTag } from 'next/cache'

import { runAfterResponse } from '@/lib/after-response'

export type StorefrontCacheTag = 'products' | 'categories' | 'promotions' | 'pages'

/** The caches the "Storefront caching" switch in Site Settings turns on and off. */
export const CATALOG_CACHE_TAGS: StorefrontCacheTag[] = ['products', 'categories', 'promotions']

/** Every storefront cache: what the "Refresh storefront" button in Site Settings clears. */
export const STOREFRONT_CACHE_TAGS: StorefrontCacheTag[] = [...CATALOG_CACHE_TAGS, 'pages']

/**
 * The "Storefront caching" switch (Site Settings). Only an explicit `false`
 * turns the catalogue cache off: a settings row saved before the switch existed,
 * or the fallback doc used while the database is unreachable, keeps caching on.
 */
export function isCatalogCacheEnabled(
  settings: { catalogCacheEnabled?: boolean | null } | null | undefined,
): boolean {
  return settings?.catalogCacheEnabled !== false
}

function expireTags(tags: StorefrontCacheTag[]) {
  for (const tag of tags) {
    try {
      // Next 16 requires a profile. { expire: 0 } keeps the Next 15 behaviour
      // (expire now, next request refetches) instead of 'max' (serve stale).
      revalidateTag(tag, { expire: 0 })
    } catch {
      // Outside Next.js request scope — TTL expiry will pick up the change.
    }
  }
}

/**
 * Invalidate storefront caches after a CMS change so edits appear immediately
 * instead of waiting for the cache TTL. Safe to call from Payload collection
 * hooks: when Payload runs outside a Next.js request scope (seed/import
 * scripts), revalidateTag throws and we fall back to TTL expiry.
 *
 * Hooks run inside Payload's still-open transaction, so a storefront request
 * that lands before the commit would re-cache the old rows for a whole TTL.
 * The tags are therefore expired a second time once the response has been
 * sent, which is after the commit.
 */
export function revalidateStorefrontTags(...tags: StorefrontCacheTag[]) {
  if (!tags.length) return
  expireTags(tags)
  void runAfterResponse(async () => expireTags(tags))
}
