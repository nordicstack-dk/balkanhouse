import { describe, it, expect, vi, beforeEach } from 'vitest'

// Security review INPUT-2: `?q=` must be a bounded single string before it
// reaches the uncached database search.

const queries: { text: string; params: unknown[] }[] = []

vi.mock('@/lib/payload', () => ({
  getPayloadClient: async () => ({
    db: {
      pool: {
        query: async (text: string, params: unknown[] = []) => {
          queries.push({ text, params })
          return text.includes('count(*)')
            ? { rows: [{ total: 1 }] }
            : { rows: [{ product_id: 7 }] }
        },
      },
    },
  }),
}))

import {
  SEARCH_LIMITS,
  matchesSearch,
  normalizePageParam,
  normalizeSearchParam,
  searchTokens,
} from '@/lib/search'
import { searchProductIds } from '@/lib/search-db'
import { PUBLISHED_STOCK_STATUSES } from '@/lib/contracts'

describe('normalizeSearchParam', () => {
  it('uses the first value of a repeated ?q=', () => {
    expect(normalizeSearchParam(['a', 'b'])).toBe('a')
    expect(normalizeSearchParam(['  cozonac  ', 'x'])).toBe('cozonac')
    expect(normalizeSearchParam([])).toBeUndefined()
    expect(normalizeSearchParam([42])).toBeUndefined()
  })

  it('ignores non-strings and empty values', () => {
    for (const value of [undefined, null, 42, {}, true, '', '   ']) {
      expect(normalizeSearchParam(value)).toBeUndefined()
    }
  })

  it('trims, collapses whitespace and strips control characters', () => {
    expect(normalizeSearchParam('  țuică \t  de\nprune ')).toBe('țuică de prune')
    expect(normalizeSearchParam('brânză\u0000\u202Etelemea')).toBe('brânză telemea')
  })

  it('caps the query at 100 characters', () => {
    const long = normalizeSearchParam('x'.repeat(10_000))
    expect(long).toHaveLength(SEARCH_LIMITS.maxQueryLength)
    // Never splits a surrogate pair.
    const emoji = normalizeSearchParam('😀'.repeat(200))
    expect(Array.from(emoji ?? '')).toHaveLength(100)
    expect(emoji).not.toMatch(/[\uD800-\uDBFF]$/)
  })

  it('keeps at most 6 words and ignores the rest', () => {
    expect(normalizeSearchParam('a b c d e f g h')).toBe('a b c d e f')
    expect(normalizeSearchParam('a '.repeat(7000))?.split(' ')).toHaveLength(6)
  })

  it('leaves a normal query unchanged', () => {
    expect(normalizeSearchParam('Brânză de burduf')).toBe('Brânză de burduf')
  })
})

describe('normalizePageParam', () => {
  it('parses, defaults and clamps ?page=', () => {
    expect(normalizePageParam(undefined)).toBe(1)
    expect(normalizePageParam('3')).toBe(3)
    expect(normalizePageParam(['4', '9'])).toBe(4)
    expect(normalizePageParam('0')).toBe(1)
    expect(normalizePageParam('-5')).toBe(1)
    expect(normalizePageParam('abc')).toBe(1)
    expect(normalizePageParam('99999999')).toBe(SEARCH_LIMITS.maxPage)
  })
})

describe('searchTokens', () => {
  it('de-duplicates and caps at 6, keeping one-character tokens (REV-7)', () => {
    expect(searchTokens('cozonac cozonac a')).toEqual(['cozonac', 'a'])
    expect(searchTokens('vitamin c')).toEqual(['vitamin', 'c'])
    expect(searchTokens('ulei 1 l')).toEqual(['ulei', '1', 'l'])
    expect(searchTokens('a a a b')).toEqual(['a', 'b'])
    expect(searchTokens('a b')).toEqual(['a', 'b'])
    expect(searchTokens('aa bb cc dd ee ff gg hh')).toEqual(['aa', 'bb', 'cc', 'dd', 'ee', 'ff'])
  })

  it('keeps the in-memory fallback consistent', () => {
    expect(matchesSearch('Cozonac cu nucă', 'cozonac a')).toBe(true)
    expect(matchesSearch('Cozonac cu nucă', 'nuca')).toBe(true)
    expect(matchesSearch('Ulei de floarea-soarelui 1 l', 'ulei 1 l')).toBe(true)
    expect(matchesSearch('Vitamina D3', 'vitamin c')).toBe(false)
  })
})

describe('searchProductIds bounds the SQL it builds', () => {
  beforeEach(() => {
    queries.length = 0
  })

  it('passes at most 6 tokens worth of parameters for a huge query', async () => {
    const result = await searchProductIds('ro', {
      search: Array.from({ length: 5000 }, (_, i) => `w${i}`).join(' '),
      limit: 24,
      offset: 0,
    })
    expect(result).toEqual({ ids: [7], total: 1 })
    const [count, rows] = queries
    // locale + default locale + published statuses + full query, plus 3 per token.
    expect(count.params).toHaveLength(
      2 + PUBLISHED_STOCK_STATUSES.length + 1 + SEARCH_LIMITS.maxTokens * 3,
    )
    const likeParams = count.params.filter((p) => typeof p === 'string' && p.startsWith('%'))
    expect(likeParams).toHaveLength(SEARCH_LIMITS.maxTokens * 2)
    expect(rows.params.slice(-2)).toEqual([24, 0])
  })

  it('caps the full-query parameter at 100 characters', async () => {
    await searchProductIds('ro', { search: 'x'.repeat(10_000), limit: 24, offset: 0 })
    const strings = queries[0].params.filter((p): p is string => typeof p === 'string')
    for (const value of strings) expect(value.length).toBeLessThanOrEqual(102)
  })

  it('runs no query for a blank search', async () => {
    expect(await searchProductIds('ro', { search: '   ', limit: 24, offset: 0 })).toEqual({
      ids: [],
      total: 0,
    })
    expect(queries).toHaveLength(0)
  })
})
