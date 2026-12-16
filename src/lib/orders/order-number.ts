import { randomInt } from 'node:crypto'

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const RANDOM_LENGTH = 8

// `BH-<ms timestamp, base36>-<8 random base36 chars>`. 8 chars (~2.8e12
// combinations) on top of a millisecond timestamp makes an in-same-millisecond
// collision negligible; createOrder also retries on the unique-constraint
// violation as a backstop (audit F30).
//
// The random half comes from the CSPRNG (security review AUTHZ-2 / PT-3): the
// order number is all it takes to open the confirmation page, so it must not
// be predictable from other orders' numbers, which Math.random would allow.
export function generateOrderNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase()
  let random = ''
  for (let i = 0; i < RANDOM_LENGTH; i += 1) random += ALPHABET[randomInt(ALPHABET.length)]
  return `BH-${timestamp}-${random}`
}

/**
 * Every order number this shop has ever generated:
 *  - current:  BH-<timestamp>-<8 chars> (since 0c87489)
 *  - original: BH-<timestamp>-<Math.random().toString(36).slice(2, 6)>, i.e.
 *    up to 4 chars, occasionally fewer when the float's base36 form was short.
 * The ms timestamp in base36 has been 8 chars since 1973 and stays 8 until
 * 2059; the range leaves room on both sides.
 */
export const ORDER_NUMBER_PATTERN = /^BH-[0-9A-Z]{6,12}-[0-9A-Z]{1,8}$/

/**
 * Normalises an untrusted `?order=` value (security review AUTHZ-1): a
 * repeated key arrives as an array, and free text must never be echoed back.
 * Returns the trimmed number only when it has the shape generateOrderNumber
 * produces (now or before); anything else is `undefined`.
 */
export function parseOrderNumberParam(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length > 32) return undefined
  return ORDER_NUMBER_PATTERN.test(trimmed) ? trimmed : undefined
}
