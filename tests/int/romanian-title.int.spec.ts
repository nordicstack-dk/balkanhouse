import { describe, it, expect, vi } from 'vitest'

import {
  ensureRomanianTitleOnDefaultLocaleWrite,
  fallbackRomanianTitle,
  repairRomanianTitleAfterOtherLocaleWrite,
} from '@/lib/products/romanian-title'

function req(locale: string, titles: Record<string, string | null>) {
  const update = vi.fn(async (_args: unknown) => ({}))
  return {
    update,
    req: {
      locale,
      context: {},
      payload: {
        findByID: vi.fn(async () => ({ title: titles })),
        update,
      },
    } as never,
  }
}

describe('Romanian title is always present (audit item 23)', () => {
  it('prefers English, then Danish', () => {
    expect(fallbackRomanianTitle({ en: 'Cheese', da: 'Ost' })).toBe('Cheese')
    expect(fallbackRomanianTitle({ en: ' ', da: 'Ost' })).toBe('Ost')
    expect(fallbackRomanianTitle({})).toBeNull()
  })

  it('repairs a Romanian update of a product that has no Romanian title', async () => {
    const { req: r } = req('ro', { en: 'Cheese', ro: null })
    const data = await ensureRomanianTitleOnDefaultLocaleWrite({
      data: { priceDkk: 10 },
      originalDoc: { id: 1 },
      operation: 'update',
      req: r,
    })
    expect(data?.title).toBe('Cheese')
  })

  it('leaves a normal Romanian update alone', async () => {
    const { req: r } = req('ro', { ro: 'Brânză', en: 'Cheese' })
    const data = await ensureRomanianTitleOnDefaultLocaleWrite({
      data: { priceDkk: 10 },
      originalDoc: { id: 1 },
      operation: 'update',
      req: r,
    })
    expect(data).toEqual({ priceDkk: 10 })
  })

  it('refuses an explicitly blanked Romanian title with a clear message', async () => {
    const { req: r } = req('ro', { ro: 'Brânză', en: 'Cheese' })
    let message = ''
    try {
      await ensureRomanianTitleOnDefaultLocaleWrite({
        data: { title: '  ' },
        originalDoc: { id: 1 },
        operation: 'update',
        req: r,
      })
    } catch (err) {
      message = (err as { data?: { errors?: { message: string }[] } }).data?.errors?.[0]?.message ?? ''
    }
    expect(message).toMatch(/Romanian title is required/)
  })

  it('ignores writes in other locales before validation', async () => {
    const { req: r } = req('en', {})
    const data = await ensureRomanianTitleOnDefaultLocaleWrite({
      data: { title: 'Cheese' },
      operation: 'create',
      req: r,
    })
    expect(data).toEqual({ title: 'Cheese' })
  })

  it('copies an en title into Romanian after an en save, once', async () => {
    const missing = req('en', { en: 'Cheese', ro: null })
    expect(await repairRomanianTitleAfterOtherLocaleWrite({ doc: { id: 1, title: 'Cheese' }, req: missing.req })).toBe(true)
    const call = missing.update.mock.calls[0][0] as unknown as { locale: string; data: { title: string } }
    expect(call.locale).toBe('ro')
    expect(call.data.title).toBe('Cheese')

    const present = req('en', { en: 'Cheese', ro: 'Brânză' })
    expect(await repairRomanianTitleAfterOtherLocaleWrite({ doc: { id: 1, title: 'Cheese' }, req: present.req })).toBe(false)
    expect(present.update).not.toHaveBeenCalled()
  })
})
