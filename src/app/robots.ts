import type { MetadataRoute } from 'next'

import { getServerUrl } from '@/lib/server-url'

/** robots.txt (audit item 31). Cart, checkout, admin and API are not for crawlers. */
export default function robots(): MetadataRoute.Robots {
  const base = getServerUrl()
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/admin', '/api/', '/*/cos', '/*/checkout'],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  }
}
