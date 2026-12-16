import type { MetadataRoute } from 'next'

import { routing } from '@/i18n/routing'
import { OFFERS_SLUG } from '@/lib/promotions'
import { localeUrl, type LocalePath } from '@/lib/seo'
import { getSitemapData } from '@/lib/storefront'

// Regenerated at most hourly; it reads the tagged storefront cache.
export const revalidate = 3600

const STATIC_PATHS = ['', '/shop', `/shop/${OFFERS_SLUG}`, '/despre', '/faq', '/contact', '/confidentialitate']

/** sitemap.xml (audit item 31): static pages, categories and published products × locales. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { products, categories } = await getSitemapData()

  const entry = (path: LocalePath, lastModified?: string): MetadataRoute.Sitemap[number] => ({
    url: localeUrl(path, routing.defaultLocale),
    ...(lastModified ? { lastModified } : {}),
    alternates: {
      languages: Object.fromEntries(routing.locales.map((l) => [l, localeUrl(path, l)])),
    },
  })

  const categoryPath = (slugs: Record<string, string | undefined>): LocalePath =>
    Object.fromEntries(
      Object.entries(slugs)
        .filter(([, s]) => s)
        .map(([l, s]) => [l, `/shop/${encodeURIComponent(s as string)}`]),
    )

  return [
    ...STATIC_PATHS.map((path) => entry(path)),
    ...categories.map((c) => entry(categoryPath(c.slugs), c.updatedAt)),
    ...products.map((p) => entry(`/produs/${encodeURIComponent(p.sku)}`, p.updatedAt)),
  ]
}
