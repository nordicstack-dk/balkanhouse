import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * POST /api/admin/refresh-storefront, the "Refresh storefront" button in Site
 * Settings: a signed-in admin expires every storefront cache tag; anyone else
 * gets 401 and nothing is expired.
 */
const state = vi.hoisted(() => ({
  user: null as { id: number } | null,
  expired: [] as string[],
  authFails: false,
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('next/cache', () => ({
  revalidateTag: (tag: string) => {
    state.expired.push(tag)
  },
}))
// Runs the "after the response" pass inline, so the specs see it.
vi.mock('@/lib/after-response', () => ({
  runAfterResponse: async (work: () => Promise<unknown>) => {
    await work()
  },
}))
vi.mock('@/lib/payload', () => ({
  getPayloadClient: async () => ({
    auth: async () => {
      if (state.authFails) throw new Error('connect ETIMEDOUT db.internal:5432')
      return { user: state.user }
    },
  }),
}))

import { POST } from '@/app/api/admin/refresh-storefront/route'

beforeEach(() => {
  state.user = null
  state.expired = []
  state.authFails = false
})

describe('POST /api/admin/refresh-storefront', () => {
  it('refuses a visitor who is not signed in, and expires nothing', async () => {
    const response = await POST()

    expect(response.status).toBe(401)
    expect(state.expired).toEqual([])
  })

  it('expires every storefront cache tag for a signed-in admin', async () => {
    state.user = { id: 1 }

    const response = await POST()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect([...new Set(state.expired)].sort()).toEqual([
      'categories',
      'pages',
      'products',
      'promotions',
    ])
  })

  it('answers a generic 500 without the raw error text', async () => {
    state.authFails = true
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await POST()
    errorLog.mockRestore()

    expect(response.status).toBe(500)
    const body = JSON.stringify(await response.json())
    expect(body).toContain('Refresh failed')
    expect(body).not.toContain('ETIMEDOUT')
    expect(state.expired).toEqual([])
  })
})
