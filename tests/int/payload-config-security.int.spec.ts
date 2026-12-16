import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PAYLOAD_SECRET_PLACEHOLDER,
  checkPayloadSecretForDeploy,
  checkProductionEnv,
  payloadSecretProblem,
  resolveCsrfOrigins,
  resolvePayloadServerUrl,
  wwwTwin,
} from '@/payload.config'

// Payload config hardening: csrf allowlist and serverURL (AUTHZ-4 / SUPPLY-7),
// production boot checks (SUPPLY-10).

afterEach(() => {
  vi.unstubAllEnvs()
})

function clearVercel() {
  for (const key of [
    'VERCEL',
    'VERCEL_ENV',
    'VERCEL_URL',
    'VERCEL_BRANCH_URL',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'PORT',
  ]) {
    vi.stubEnv(key, '')
  }
}

describe('resolveCsrfOrigins', () => {
  it('allows local dev on http://localhost:3000 outside production', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    const origins = resolveCsrfOrigins()
    expect(origins).toContain('http://localhost:3000')
    expect(origins).toContain('http://127.0.0.1:3000')
    expect(origins).not.toContain('https://evil.example')
  })

  it('adds $PORT for a dev server on another port', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    vi.stubEnv('PORT', '3204')
    expect(resolveCsrfOrigins()).toContain('http://localhost:3204')
  })

  it('in production lists the configured URL and the Vercel URLs, never localhost', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://shop.example/')
    vi.stubEnv('VERCEL_URL', 'shop-abc123.vercel.app')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'shop.vercel.app')
    const origins = resolveCsrfOrigins()
    expect(origins).toEqual(
      expect.arrayContaining([
        'https://shop.example',
        'https://shop-abc123.vercel.app',
        'https://shop.vercel.app',
      ]),
    )
    expect(origins.some((o) => o.includes('localhost') || o.includes('127.0.0.1'))).toBe(false)
    // Exact origins, as browsers send them: no trailing slash, no path.
    expect(origins.every((o) => o === new URL(o).origin)).toBe(true)
  })

  it('on a preview includes the deployment and branch URLs', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://shop.example')
    vi.stubEnv('VERCEL_URL', 'shop-git-x-abc.vercel.app')
    vi.stubEnv('VERCEL_BRANCH_URL', 'shop-git-feature.vercel.app')
    expect(resolveCsrfOrigins()).toEqual(
      expect.arrayContaining([
        'https://shop-git-x-abc.vercel.app',
        'https://shop-git-feature.vercel.app',
      ]),
    )
  })
})

describe('deploy-time PAYLOAD_SECRET check (REV-2)', () => {
  const strong = 'x9Qe7Lr2Vb5Nm8Kc1Zt4Hy6Wd3Fs0Gp-Ja_Ub7Ro2Ei5Tl'

  it('payloadSecretProblem: short, empty and placeholder are refused, without echoing the value', () => {
    expect(payloadSecretProblem('short-secret-value')).toMatch(/shorter than 32/)
    expect(payloadSecretProblem('short-secret-value')).not.toContain('short-secret-value')
    expect(payloadSecretProblem(undefined)).toMatch(/shorter than 32/)
    expect(payloadSecretProblem(PAYLOAD_SECRET_PLACEHOLDER)).toMatch(/placeholder/)
    expect(payloadSecretProblem(strong)).toBeNull()
  })

  it('is enforced on Vercel builds (no NODE_ENV) and with NODE_ENV=production', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', '')
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('PAYLOAD_SECRET', 'too-short')
    expect(() => checkPayloadSecretForDeploy()).toThrow(/PAYLOAD_SECRET/)
    vi.stubEnv('VERCEL', '')
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => checkPayloadSecretForDeploy()).toThrow(/PAYLOAD_SECRET/)
    vi.stubEnv('PAYLOAD_SECRET', strong)
    expect(() => checkPayloadSecretForDeploy()).not.toThrow()
  })

  it('does not affect a local db:check against a dev database', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('PAYLOAD_SECRET', 'dev')
    expect(() => checkPayloadSecretForDeploy()).not.toThrow()
  })
})

describe('www/apex twin (REV-4)', () => {
  it('adds the www host for an apex server URL and the apex for a www one', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://balkanhouse.dk')
    expect(resolveCsrfOrigins()).toEqual(
      expect.arrayContaining(['https://balkanhouse.dk', 'https://www.balkanhouse.dk']),
    )
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://www.balkanhouse.dk')
    expect(resolveCsrfOrigins()).toEqual(
      expect.arrayContaining(['https://www.balkanhouse.dk', 'https://balkanhouse.dk']),
    )
  })

  it('also covers the custom production domain Vercel reports', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', '')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'balkanhouse.dk')
    expect(resolveCsrfOrigins()).toEqual(
      expect.arrayContaining(['https://balkanhouse.dk', 'https://www.balkanhouse.dk']),
    )
  })

  it('does not invent twins for vercel.app, localhost or IP addresses', () => {
    expect(wwwTwin('https://shop-abc.vercel.app')).toEqual([])
    expect(wwwTwin('http://localhost:3000')).toEqual([])
    expect(wwwTwin('http://127.0.0.1:3000')).toEqual([])
    expect(wwwTwin('http://[::1]:3000')).toEqual([])
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://shop.example')
    vi.stubEnv('VERCEL_URL', 'shop-abc123.vercel.app')
    const origins = resolveCsrfOrigins()
    expect(origins.some((o) => o.includes('www.shop-abc123'))).toBe(false)
  })
})

describe('resolvePayloadServerUrl', () => {
  it('is the configured origin on the production deployment', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://shop.example/')
    expect(resolvePayloadServerUrl()).toBe('https://shop.example')
  })

  it('stays unset on previews and in local dev/tests (relative admin URLs)', () => {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://shop.example')
    expect(resolvePayloadServerUrl()).toBeUndefined()
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'http://localhost:3000')
    expect(resolvePayloadServerUrl()).toBeUndefined()
  })
})

describe('checkProductionEnv (SUPPLY-10)', () => {
  function production(secret: string | undefined) {
    clearVercel()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PHASE', '')
    vi.stubEnv('CRON_SECRET', 'c'.repeat(40))
    vi.stubEnv('FLATPAY_WEBHOOK_SECRET', 'set')
    vi.stubEnv('RESEND_WEBHOOK_SECRET', 'set')
    vi.stubEnv('RESEND_FROM_EMAIL', 'Shop <orders@shop.example>')
    vi.stubEnv('PAYLOAD_SECRET', secret as string)
  }

  it('refuses a short PAYLOAD_SECRET in production', () => {
    production('too-short-secret')
    expect(() => checkProductionEnv()).toThrow(/PAYLOAD_SECRET/)
    production('')
    expect(() => checkProductionEnv()).toThrow(/PAYLOAD_SECRET/)
  })

  it('refuses the .env.example placeholder (which is exactly 32 characters)', () => {
    expect(PAYLOAD_SECRET_PLACEHOLDER).toHaveLength(32)
    production(PAYLOAD_SECRET_PLACEHOLDER)
    expect(() => checkProductionEnv()).toThrow(/placeholder/)
  })

  it('accepts a long random secret', () => {
    production('x9Qe7Lr2Vb5Nm8Kc1Zt4Hy6Wd3Fs0Gp-Ja_Ub7Ro2Ei5Tl')
    expect(() => checkProductionEnv()).not.toThrow()
  })

  it('does not check secrets during next build or outside production', () => {
    production('short')
    vi.stubEnv('NEXT_PHASE', 'phase-production-build')
    expect(() => checkProductionEnv()).not.toThrow()
    production('short')
    vi.stubEnv('NODE_ENV', 'development')
    expect(() => checkProductionEnv()).not.toThrow()
  })

  it('only warns about a missing CRON_SECRET', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    production('x9Qe7Lr2Vb5Nm8Kc1Zt4Hy6Wd3Fs0Gp-Ja_Ub7Ro2Ei5Tl')
    vi.stubEnv('CRON_SECRET', '')
    expect(() => checkProductionEnv()).not.toThrow()
    expect(warn.mock.calls.some(([m]) => String(m).includes('CRON_SECRET'))).toBe(true)
    warn.mockRestore()
  })
})
