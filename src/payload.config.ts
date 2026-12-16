import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { vercelBlobStorage } from '@payloadcms/storage-vercel-blob'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { AnalyticsEvents } from './collections/AnalyticsEvents'
import { AnalyticsSalts } from './collections/AnalyticsSalts'
import { Categories } from './collections/Categories'
import { Customers } from './collections/Customers'
import { Media } from './collections/Media'
import { OrderEmails } from './collections/OrderEmails'
import { Orders } from './collections/Orders'
import { PaymentEvents } from './collections/PaymentEvents'
import { Products } from './collections/Products'
import { Promotions } from './collections/Promotions'
import { Users } from './collections/Users'
import { About } from './globals/About'
import { Contact } from './globals/Contact'
import { Faq } from './globals/Faq'
import { Settings } from './globals/Settings'
import { getServerUrl } from './lib/server-url'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

/**
 * pg-connection-string warns that sslmode=prefer/require/verify-ca are currently
 * treated as aliases for verify-full, and that pg v9 will change them to weaker
 * libpq semantics. We rely on the current (verify-full) behavior — Neon presents
 * a publicly-trusted cert, so full verification works — so make it explicit.
 * This both silences the warning and locks in today's behavior across the pg
 * upgrade. No-op if the URL has no sslmode or already uses verify-full.
 */
function resolveDatabaseUrl(): string {
  const url = process.env.DATABASE_URL || ''

  // On serverless, each concurrent invocation opens its own pool; safety depends
  // on DATABASE_URL pointing at Neon's pooled (`-pooler`) endpoint. Warn loudly
  // in production if it does not, so a direct-endpoint misconfiguration can't
  // silently exhaust Neon connections under load (audit F23).
  if (process.env.NODE_ENV === 'production' && url && !/-pooler\./.test(url)) {
    console.warn(
      '[db] DATABASE_URL does not look like a Neon pooler endpoint (-pooler). ' +
        'Use the pooled connection string on serverless to avoid connection exhaustion.',
    )
  }

  return url.replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/i, '$1verify-full')
}

/**
 * Production boot checks (audit item 16). Blob storage is required on Vercel:
 * without the token, uploads silently fall back to the instance's ephemeral
 * disk and every product image breaks after the next deploy. The Resend test
 * sender is a deliberate owner choice until the Resend plan is upgraded, so it
 * only warns; switch this to a throw once a verified sender is configured.
 *
 * PAYLOAD_SECRET (audit SUPPLY-10) signs the admin session JWTs: in production
 * it must be at least 32 characters and not the .env.example placeholder, or
 * the server refuses to start. The runtime check is skipped while `next build`
 * evaluates the config (NODE_ENV=production there too, but nothing is served
 * and CI/local builds may not have runtime secrets). The deploy-time check is
 * scripts/db-check.ts, which runs in the Vercel buildCommand before the build
 * and calls checkPayloadSecretForDeploy(): a bad secret fails the build and the
 * previous deployment stays live (review REV-2). Both use payloadSecretProblem.
 * CRON_SECRET and the webhook secrets only warn: their routes already fail
 * closed (503/401), and taking the whole shop down because the cron or a
 * webhook is unconfigured would cost more than it protects.
 */
export const PAYLOAD_SECRET_PLACEHOLDER = 'your-payload-secret-min-32-chars'
export const MIN_PAYLOAD_SECRET_LENGTH = 32

/** Why this PAYLOAD_SECRET is unacceptable for a deployment, or null. Never echoes the value. */
export function payloadSecretProblem(secret: string | undefined): string | null {
  const value = (secret ?? '').trim()
  if (value === PAYLOAD_SECRET_PLACEHOLDER) {
    return 'PAYLOAD_SECRET is the .env.example placeholder.'
  }
  if (value.length < MIN_PAYLOAD_SECRET_LENGTH) {
    return `PAYLOAD_SECRET is shorter than ${MIN_PAYLOAD_SECRET_LENGTH} characters.`
  }
  return null
}

function assertPayloadSecret(): void {
  const problem = payloadSecretProblem(process.env.PAYLOAD_SECRET)
  if (problem) {
    throw new Error(
      `[config] ${problem} It must be a random value of at least ${MIN_PAYLOAD_SECRET_LENGTH} characters ` +
        '(not the .env.example placeholder). It signs admin sessions; generate one with ' +
        '`openssl rand -base64 48` and set it in the deployment environment.',
    )
  }
}

/**
 * Deploy-time PAYLOAD_SECRET check for scripts/db-check.ts (review REV-2).
 * Enforced on Vercel (production and preview builds: both run with
 * NODE_ENV=production at runtime, where a bad secret would take every page
 * down) and whenever NODE_ENV=production; a local `pnpm db:check` against a
 * dev database is not affected.
 */
export function checkPayloadSecretForDeploy(): void {
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') assertPayloadSecret()
}

export function checkProductionEnv(): void {
  if (process.env.VERCEL === '1' && !process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error(
      '[config] BLOB_READ_WRITE_TOKEN is not set on Vercel. Media uploads would be lost; add the Blob token to the project environment.',
    )
  }
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') {
    assertPayloadSecret()
    for (const name of ['CRON_SECRET', 'FLATPAY_WEBHOOK_SECRET', 'RESEND_WEBHOOK_SECRET']) {
      if (!process.env[name]?.trim()) {
        console.warn(`[config] ${name} is not set; the route that needs it will refuse every request.`)
      }
    }
    const cron = process.env.CRON_SECRET?.trim()
    if (cron && cron.length < 32) {
      console.warn('[config] CRON_SECRET is shorter than 32 characters; use a long random value.')
    }
  }
  if (process.env.NODE_ENV === 'production') {
    const from = process.env.RESEND_FROM_EMAIL?.trim()
    if (!from || /@resend\.dev>?$/i.test(from)) {
      console.warn(
        '[config] RESEND_FROM_EMAIL is not a verified sender (Resend test sender in use). ' +
          'Order emails only reach the Resend account owner until a verified domain is configured.',
      )
    }
  }
}

checkProductionEnv()

function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url)
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/** A real production deployment (not a Vercel preview, not local dev/tests). */
function isProductionDeployment(): boolean {
  return process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV !== 'preview'
}

/**
 * Payload `serverURL` (audit AUTHZ-4 / SUPPLY-7): the configured public URL,
 * but only on the production deployment. Payload's admin builds absolute API
 * URLs from it, so on a preview (whose getServerUrl() may be the production
 * domain) or a local dev server on another port it would send the admin to the
 * wrong host. There it stays unset (relative URLs) and `csrf` below still
 * applies.
 */
export function resolvePayloadServerUrl(): string | undefined {
  if (!isProductionDeployment()) return undefined
  return originOf(getServerUrl()) ?? undefined
}

/**
 * Payload `csrf` allowlist (audit AUTHZ-4 / SUPPLY-7). With a non-empty list
 * Payload accepts the admin session cookie only when the request's Origin is
 * listed, or, without an Origin, when Sec-Fetch-Site is same-origin/same-site/
 * none; anything else is treated as anonymous. Bearer/JWT header auth is not
 * affected. Without this the cookie was accepted from any Origin and CSRF
 * protection rested on SameSite=Lax alone.
 *
 * Allowed: the configured server URL, this deployment's Vercel URLs
 * (VERCEL_URL, VERCEL_BRANCH_URL, VERCEL_PROJECT_PRODUCTION_URL), the www/apex
 * twin of each custom domain (see wwwTwin) and, outside production, local dev
 * on http://localhost:3000 (plus $PORT).
 */
export function resolveCsrfOrigins(): string[] {
  const candidates = [getServerUrl()]
  for (const host of [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    const trimmed = host?.trim()
    if (trimmed) candidates.push(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  }
  if (process.env.NODE_ENV !== 'production') {
    const ports = new Set(['3000', process.env.PORT?.trim()].filter(Boolean) as string[])
    for (const port of ports) {
      candidates.push(`http://localhost:${port}`, `http://127.0.0.1:${port}`)
    }
  }
  const origins = candidates.map(originOf).filter((o): o is string => Boolean(o))
  return [...new Set(origins.flatMap((o) => [o, ...wwwTwin(o)]))]
}

/**
 * The www/apex counterpart of a custom-domain origin (review REV-4): when both
 * example.dk and www.example.dk serve the shop without a redirect, an admin on
 * the other host would otherwise have every write treated as anonymous.
 * Not for localhost, IP addresses or *.vercel.app (those are exact hosts).
 */
export function wwwTwin(origin: string): string[] {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return []
  }
  const host = url.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.vercel.app') ||
    !host.includes('.') ||
    /^[\d.]+$/.test(host) ||
    host.includes(':')
  ) {
    return []
  }
  const twinHost = host.startsWith('www.') ? host.slice(4) : `www.${host}`
  if (!twinHost.includes('.')) return []
  const port = url.port ? `:${url.port}` : ''
  return [`${url.protocol}//${twinHost}${port}`]
}

function resolveQueryTimeoutMs(): number | undefined {
  const raw = process.env.DB_QUERY_TIMEOUT_MS
  if (raw === undefined || raw === '') return 8_000
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const serverURL = resolvePayloadServerUrl()

/**
 * Largest accepted upload (audit SUPPLY-5). Vercel already caps request bodies
 * at 4.5 MB; this gives a clear 413 instead of a truncated file elsewhere
 * (local, self-hosted). Without abortOnLimit, busboy would silently truncate
 * the file and Payload would store the cut-off image.
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

export default buildConfig({
  admin: {
    user: Users.slug,
    meta: {
      titleSuffix: ' — Balkan House',
    },
    components: {
      beforeDashboard: ['@/components/admin/OrdersAttention#OrdersAttentionPanel'],
      // Custom views get no nav entry of their own, so the sidebar link is
      // added explicitly — otherwise the dashboard is URL-only.
      afterNavLinks: ['@/components/admin/statistics/StatisticsNavLink#StatisticsNavLink'],
      views: {
        statistics: {
          Component: '@/components/admin/statistics/StatisticsView#StatisticsView',
          path: '/statistics',
        },
      },
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  collections: [
    Users,
    Media,
    Categories,
    Products,
    Promotions,
    Orders,
    Customers,
    OrderEmails,
    PaymentEvents,
    AnalyticsEvents,
    AnalyticsSalts,
  ],
  globals: [Settings, About, Faq, Contact],
  ...(serverURL ? { serverURL } : {}),
  csrf: resolveCsrfOrigins(),
  upload: {
    limits: { fileSize: MAX_UPLOAD_BYTES },
    abortOnLimit: true,
    responseOnLimit: 'File too large: the maximum upload size is 10 MB.',
  },
  editor: lexicalEditor(),
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  // GraphQL is unused (the storefront uses the local API; the admin uses REST),
  // so disable it entirely to remove the endpoint and playground surface (audit F34).
  graphQL: {
    disable: true,
  },
  db: postgresAdapter({
    pool: {
      connectionString: resolveDatabaseUrl(),
      // Serverless-tuned pool: small per-instance cap plus timeouts so a slow
      // gateway or spike can't pile up idle connections (audit F23).
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      // Client-side cap on any single query (audit item 21), so a stuck query
      // fails the request instead of holding a function to its platform
      // timeout. A server-side statement_timeout must NOT be sent as a startup
      // option: Neon's -pooler endpoint (PgBouncer) rejects it. Set it on the
      // role instead: ALTER ROLE <app_role> SET statement_timeout = '8s';
      // DB_QUERY_TIMEOUT_MS=0 turns it off (db:push sets this for slow DDL).
      query_timeout: resolveQueryTimeoutMs(),
    },
    push: process.env.PAYLOAD_DISABLE_DB_PUSH !== 'true',
  }),
  sharp,
  localization: {
    locales: ['ro', 'da', 'en'],
    fallback: true,
    defaultLocale: 'ro',
  },
  plugins: [
    vercelBlobStorage({
      enabled: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
      access: 'public',
      collections: {
        media: {
          disablePayloadAccessControl: true,
        },
      },
      token: process.env.BLOB_READ_WRITE_TOKEN,
    }),
  ],
})
