import createNextIntlPlugin from 'next-intl/plugin'
import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import { blobPublicHost } from './src/lib/blob-host'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const isDev = process.env.NODE_ENV !== 'production'

// Product image store, exact host when BLOB_PUBLIC_HOST is set (INPUT-5).
const blobHost = blobPublicHost(process.env.BLOB_PUBLIC_HOST)

/**
 * Server Actions origin allow-list (pentest PT-1). Next rejects a Server
 * Action whose Origin does not match the request's Host (or X-Forwarded-Host);
 * `allowedOrigins` only ADDS origins accepted on top of that same-host check,
 * it does not restrict it. Listing the configured public host keeps actions
 * working when a proxy rewrites Host. Read at build time; when
 * NEXT_PUBLIC_SERVER_URL is unset or invalid nothing is added.
 */
function serverActionsAllowedOrigins(): string[] | undefined {
  const raw = process.env.NEXT_PUBLIC_SERVER_URL
  if (!raw) return undefined
  try {
    return [new URL(raw).host]
  } catch {
    return undefined
  }
}
const allowedOrigins = serverActionsAllowedOrigins()

/**
 * Content Security Policy, REPORT-ONLY for now (audit item 15): browsers log
 * violations in the console but block nothing, so the policy can be tightened
 * against real traffic before it is enforced. Payload's admin and next/font
 * need inline styles, Next needs inline bootstrap scripts, product images come
 * from Vercel Blob, and payment happens on Frisbii's own page (a redirect, so
 * it needs no allowance here). Switch the header name to
 * Content-Security-Policy once the console stays clean.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://${blobHost}`,
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // SAMEORIGIN rather than DENY so admin features that frame the site itself
  // keep working; no other site may frame it (clickjacking).
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  // Browsers ignore HSTS over plain http, so this is inert on localhost.
  // No includeSubDomains/preload until every subdomain is known to be HTTPS.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
  },
  { key: 'Content-Security-Policy-Report-Only', value: contentSecurityPolicy },
]

const nextConfig: NextConfig = {
  // Drops "X-Powered-By: Next.js, Payload" (withPayload respects this).
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }]
  },
  images: {
    formats: ['image/avif', 'image/webp'],
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
    ],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: blobHost,
        pathname: '/**',
      },
    ],
  },
  ...(allowedOrigins ? { experimental: { serverActions: { allowedOrigins } } } : {}),
  // Next 16 builds with Turbopack by default. Same resolution as the webpack
  // extensionAlias below, which stays for `next build --webpack`.
  turbopack: {
    resolveExtensions: ['.mdx', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts', '.json'],
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
}

export default withPayload(withNextIntl(nextConfig), { devBundleServerPackages: false })
