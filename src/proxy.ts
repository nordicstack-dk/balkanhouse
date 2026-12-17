import createMiddleware from 'next-intl/middleware'

import { routing } from './i18n/routing'

/**
 * Next 16 proxy (formerly middleware.ts; same behaviour, now on the Node.js
 * runtime, which is Next 16's only runtime for proxy).
 *
 * Locale routing only. Root files (`/robots.txt`, `/sitemap.xml`,
 * `/favicon.ico`, `/icon.svg`) are no longer matched here: they are real
 * routes now (src/app/robots.ts, sitemap.ts, favicon.ico, icon.svg), and the
 * old rule answered 404 for them before the app could (audit items 31 and 38).
 * Other dotted paths were never matched (see the negative lookahead below).
 */
export default createMiddleware(routing)

export const config = {
  matcher: ['/', '/(ro|da|en)/:path*', '/((?!api|admin|_next|_vercel|.*\\..*).*)'],
}
