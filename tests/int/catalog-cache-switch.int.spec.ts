import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The "Storefront caching" switch in Site Settings: on, catalogue reads go
 * through the tagged cache; off, they go straight to the database.
 */
const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  /** Cache keys handed to unstable_cache, as joined strings. */
  cachedKeys: [] as string[],
  cachedTags: [] as string[][],
  find: [] as string[],
  expired: [] as string[],
}))

vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: () => unknown, key: string[], options: { tags?: string[] }) =>
    () => {
      state.cachedKeys.push(key.join('/'))
      state.cachedTags.push(options.tags ?? [])
      return fn()
    },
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
    find: async ({ collection }: { collection: string }) => {
      state.find.push(collection)
      return { docs: [{ id: 1, sku: 'BH-001' }], page: 1, totalPages: 1 }
    },
    findGlobal: async () => state.settings,
  }),
}))

import { Settings } from '@/globals/Settings'
import { isCatalogCacheEnabled } from '@/lib/revalidate-storefront'
import { getCategories, getProductBySku, getProductsPage } from '@/lib/storefront'

const catalogueKeys = () => state.cachedKeys.filter((key) => key !== 'storefront/settings')

beforeEach(() => {
  state.settings = { id: 1 }
  state.cachedKeys = []
  state.cachedTags = []
  state.find = []
  state.expired = []
})

describe('isCatalogCacheEnabled', () => {
  it('is off only for an explicit false', () => {
    expect(isCatalogCacheEnabled({ catalogCacheEnabled: false })).toBe(false)
    expect(isCatalogCacheEnabled({ catalogCacheEnabled: true })).toBe(true)
    // A row saved before the switch existed, and the fallback doc used when the
    // database is unreachable, keep caching on.
    expect(isCatalogCacheEnabled({ catalogCacheEnabled: null })).toBe(true)
    expect(isCatalogCacheEnabled({})).toBe(true)
    expect(isCatalogCacheEnabled(null)).toBe(true)
  })
})

describe('catalogue reads follow the switch', () => {
  it('uses the tagged cache while the switch is on', async () => {
    state.settings = { id: 1, catalogCacheEnabled: true }

    await getProductBySku('BH-001', 'ro')
    await getProductsPage({ locale: 'ro', page: 1 })
    await getCategories('ro')

    expect(catalogueKeys()).toEqual([
      'storefront/product/BH-001/ro',
      'storefront/products-page/ro/all/1',
      'storefront/categories/ro',
    ])
    expect(state.find).toEqual(['products', 'products', 'categories'])
  })

  it('keeps caching when the settings row has no value for the switch', async () => {
    await getProductBySku('BH-001', 'ro')
    expect(catalogueKeys()).toEqual(['storefront/product/BH-001/ro'])
  })

  it('reads the database directly while the switch is off', async () => {
    state.settings = { id: 1, catalogCacheEnabled: false }

    const product = await getProductBySku('BH-001', 'ro')
    await getProductsPage({ locale: 'ro', page: 1 })
    await getCategories('ro')

    expect(product).toMatchObject({ sku: 'BH-001' })
    // Only the settings doc, which carries the switch, still comes from the cache.
    expect(catalogueKeys()).toEqual([])
    expect(state.cachedKeys).toContain('storefront/settings')
    expect(state.find).toEqual(['products', 'products', 'categories'])
  })
})

describe('saving Site Settings', () => {
  type AfterChange = (args: { doc: unknown; previousDoc: unknown }) => unknown
  const afterChange = () => (Settings.hooks?.afterChange ?? []) as unknown as AfterChange[]

  it('clears only the page cache when the switch did not move', () => {
    for (const hook of afterChange()) {
      hook({ doc: { catalogCacheEnabled: true }, previousDoc: {} })
    }
    // Once inside the hook, once more after the response (after the commit).
    expect(state.expired).toEqual(['pages', 'pages'])
  })

  it('also clears the catalogue caches when the switch is flipped', () => {
    for (const hook of afterChange()) {
      hook({ doc: { catalogCacheEnabled: true }, previousDoc: { catalogCacheEnabled: false } })
    }
    expect([...new Set(state.expired)].sort()).toEqual([
      'categories',
      'pages',
      'products',
      'promotions',
    ])
  })
})
