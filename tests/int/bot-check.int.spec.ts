import { describe, expect, it, vi } from 'vitest'

import { isHumanCheckout } from '@/lib/bot-check'
import { BOTID_PROTECTED_ROUTES } from '@/lib/bot-check-routes'
import { routing } from '@/i18n/routing'

const onVercel = { VERCEL: '1' } as NodeJS.ProcessEnv

describe('isHumanCheckout (Vercel BotID)', () => {
  it('skips the check off Vercel, so local runs and e2e are unaffected', async () => {
    const check = vi.fn()
    expect(await isHumanCheckout({ env: {} as NodeJS.ProcessEnv, check })).toBe(true)
    expect(check).not.toHaveBeenCalled()
  })

  it('lets humans through on Vercel', async () => {
    expect(await isHumanCheckout({ env: onVercel, check: async () => ({ isBot: false }) })).toBe(true)
  })

  it('blocks bots on Vercel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await isHumanCheckout({ env: onVercel, check: async () => ({ isBot: true }) })).toBe(false)
    warn.mockRestore()
  })

  it('BOTID_DISABLED switches the check off', async () => {
    const check = vi.fn(async () => ({ isBot: true }))
    for (const value of ['1', 'true']) {
      expect(await isHumanCheckout({ env: { ...onVercel, BOTID_DISABLED: value }, check })).toBe(true)
    }
    expect(check).not.toHaveBeenCalled()
  })

  it('lets the order through and logs when BotID itself fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const check = async () => {
      throw new Error('OIDC token missing')
    }
    expect(await isHumanCheckout({ env: onVercel, check })).toBe(true)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

describe('BotID protected routes', () => {
  // Same wildcard rule the botid client uses to decide which requests get the challenge.
  const matches = (path: string) =>
    BOTID_PROTECTED_ROUTES.some(({ path: pattern, method }) => {
      const re = new RegExp(`^${pattern.replace(/[.?+^$[\]\\(){}|-]/g, '\\$&').split('*').join('.*')}$`)
      return method === 'POST' && re.test(path)
    })

  it('cover the checkout page in every locale', () => {
    for (const locale of routing.locales) expect(matches(`/${locale}/checkout`)).toBe(true)
  })

  it('leave other pages alone', () => {
    for (const path of ['/ro', '/ro/shop', '/ro/checkout/confirmation', '/api/analytics/collect']) {
      expect(matches(path)).toBe(false)
    }
  })
})
