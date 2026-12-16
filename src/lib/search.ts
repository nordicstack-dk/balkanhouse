/**
 * Diacritic-insensitive product search helpers.
 *
 * Titles and queries are normalized the same way, so "tuica" matches
 * "Țuică", "pain" matches "Pâine" and Danish "blabar" would match
 * "blåbær". Romanian and most Latin diacritics decompose via NFD; the
 * few letters that don't (ø, æ, đ, ł, ß) are mapped explicitly.
 */

const SPECIAL_CHARS: Record<string, string> = {
  ø: 'o',
  æ: 'ae',
  đ: 'd',
  ł: 'l',
  ß: 'ss',
}

export function normalizeForSearch(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[øæđłß]/g, (c) => SPECIAL_CHARS[c] ?? c)
}

/**
 * Bounds on the shop search query (security review INPUT-2). The search path
 * is not cached and every token adds SQL work per product row, so a long or
 * many-word `?q=` must not reach the database as is.
 */
export const SEARCH_LIMITS = {
  /** Characters kept from `?q=`; the rest is ignored. */
  maxQueryLength: 100,
  /** Whitespace-separated words kept; the rest are ignored. */
  maxTokens: 6,
  /** Highest `?page=` honoured; bounds the SQL OFFSET. */
  maxPage: 1000,
} as const

// C0/C1 control characters, zero-width and bidi formatting characters.
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/**
 * Turns a raw `?q=` search param into a bounded query string, or undefined.
 * A repeated `?q=a&q=b` arrives as an array: the first value is used. Anything
 * that is not a string is ignored. Whitespace is collapsed, then the value is
 * cut to maxTokens words and maxQueryLength characters.
 */
export function normalizeSearchParam(value: unknown): string | undefined {
  const first = Array.isArray(value) ? value[0] : value
  if (typeof first !== 'string') return undefined
  const words = first.replace(CONTROL_CHARS, ' ').split(/\s+/).filter(Boolean)
  const joined = words.slice(0, SEARCH_LIMITS.maxTokens).join(' ')
  // Cut by code point so a surrogate pair is never split.
  const capped = Array.from(joined).slice(0, SEARCH_LIMITS.maxQueryLength).join('').trim()
  return capped || undefined
}

/** `?page=` → integer in 1..maxPage; an array uses its first value. */
export function normalizePageParam(value: unknown): number {
  const first = Array.isArray(value) ? value[0] : value
  const parsed = typeof first === 'string' ? parseInt(first, 10) : NaN
  if (!Number.isFinite(parsed) || parsed < 1) return 1
  return Math.min(parsed, SEARCH_LIMITS.maxPage)
}

/**
 * Tokens of an already normalized query, as searched: duplicates removed,
 * one-letter tokens dropped when longer ones exist, at most maxTokens kept.
 */
export function searchTokens(normalizedQuery: string): string[] {
  const unique = [...new Set(normalizedQuery.split(/\s+/).filter(Boolean))]
  const longer = unique.filter((token) => Array.from(token).length > 1)
  return (longer.length ? longer : unique).slice(0, SEARCH_LIMITS.maxTokens)
}

/** Every whitespace-separated token of the query must appear in the text. */
export function matchesSearch(text: string | null | undefined, query: string): boolean {
  const normalized = normalizeForSearch(text)
  const tokens = searchTokens(normalizeForSearch(query))
  if (!tokens.length) return true
  return tokens.every((token) => normalized.includes(token))
}
