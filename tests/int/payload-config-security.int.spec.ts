import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveCsrfOrigins, resolvePayloadServerUrl } from '@/payload.config'

// Payload config hardening: csrf allowlist and serverURL (AUTHZ-4 / SUPPLY-7).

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
