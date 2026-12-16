import { revalidateTag } from 'next/cache'

export type StorefrontCacheTag = 'products' | 'categories' | 'promotions' | 'pages'

/**
 * Invalidate storefront caches after a CMS change so edits appear immediately
 * instead of waiting for the cache TTL. Safe to call from Payload collection
 * hooks: when Payload runs outside a Next.js request scope (seed/import
 * scripts), revalidateTag throws and we fall back to TTL expiry.
 */
export function revalidateStorefrontTags(...tags: StorefrontCacheTag[]) {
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
