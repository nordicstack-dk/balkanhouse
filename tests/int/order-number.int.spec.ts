import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ORDER_NUMBER_PATTERN,
  generateOrderNumber,
  parseOrderNumberParam,
} from '@/lib/orders/order-number'
import { verifyPaymentOnReturn } from '@/lib/orders/verify-payment-return'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('generateOrderNumber (security review AUTHZ-2 / PT-3)', () => {
  it('keeps the BH-<timestamp>-<8 chars> format', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(generateOrderNumber()).toMatch(/^BH-[0-9A-Z]{8}-[0-9A-Z]{8}$/)
    }
  })

  it('no longer uses Math.random', () => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
    const a = generateOrderNumber()
    const b = generateOrderNumber()
    expect(spy).not.toHaveBeenCalled()
    expect(a).not.toBe(b)
  })

  it('generates numbers the confirmation-page validator accepts', () => {
    for (let i = 0; i < 50; i += 1) {
      const n = generateOrderNumber()
      expect(parseOrderNumberParam(n)).toBe(n)
    }
  })
})

describe('parseOrderNumberParam (security review AUTHZ-1)', () => {
  it('accepts current and legacy production order numbers', () => {
    // Current generator (8 random chars) and the original one (up to 4 chars).
    expect(parseOrderNumberParam('BH-MXQQWQ99-J6LZ8N2J')).toBe('BH-MXQQWQ99-J6LZ8N2J')
    expect(parseOrderNumberParam('BH-MBXK2Q1A-7F3K')).toBe('BH-MBXK2Q1A-7F3K')
    expect(parseOrderNumberParam('BH-MBXK2Q1A-7F')).toBe('BH-MBXK2Q1A-7F')
    expect(parseOrderNumberParam('  BH-MXQQWQ99-J6LZ8N2J  ')).toBe('BH-MXQQWQ99-J6LZ8N2J')
  })

  it('matches every number the original Math.random generator could have produced', () => {
    for (let i = 0; i < 200; i += 1) {
      const legacy = `BH-${Date.now().toString(36).toUpperCase()}-${Math.random()
        .toString(36)
        .slice(2, 6)
        .toUpperCase()}`
      expect(legacy).toMatch(ORDER_NUMBER_PATTERN)
    }
  })

  it('rejects arrays, free text and other non-strings', () => {
    expect(parseOrderNumberParam(['BH-MXQQWQ99-J6LZ8N2J', 'x'])).toBeUndefined()
    expect(parseOrderNumberParam('Plata nu a reusit - sunati la +45 12345678')).toBeUndefined()
    expect(parseOrderNumberParam('BH-FAKE')).toBeUndefined()
    expect(parseOrderNumberParam('bh-mxqqwq99-j6lz8n2j')).toBeUndefined()
    expect(parseOrderNumberParam('BH-MXQQWQ99-J6LZ8N2J\nInjected')).toBeUndefined()
    expect(parseOrderNumberParam('')).toBeUndefined()
    expect(parseOrderNumberParam(undefined)).toBeUndefined()
    expect(parseOrderNumberParam(42)).toBeUndefined()
    expect(parseOrderNumberParam({ toString: () => 'BH-MXQQWQ99-J6LZ8N2J' })).toBeUndefined()
  })
})

describe('verifyPaymentOnReturn with a malformed ?order= (security review AUTHZ-1)', () => {
  const payload = () => ({ find: vi.fn(async () => ({ docs: [] })) })

  it('answers order_not_found for an array instead of throwing, without a DB lookup', async () => {
    const p = payload()
    await expect(verifyPaymentOnReturn(p as never, ['a', 'b'])).resolves.toEqual({
      order: null,
      applied: false,
      reason: 'order_not_found',
    })
    expect(p.find).not.toHaveBeenCalled()
  })

  it('answers order_not_found for free text and non-strings', async () => {
    const p = payload()
    for (const value of ['hello world', null, undefined, 7, {}]) {
      await expect(verifyPaymentOnReturn(p as never, value)).resolves.toMatchObject({
        order: null,
        reason: 'order_not_found',
      })
    }
    expect(p.find).not.toHaveBeenCalled()
  })

  it('still looks up a well-formed number', async () => {
    const p = payload()
    await verifyPaymentOnReturn(p as never, ' BH-MXQQWQ99-J6LZ8N2J ')
    expect(p.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderNumber: { equals: 'BH-MXQQWQ99-J6LZ8N2J' } } }),
    )
  })
})
