import { describe, it, expect } from 'vitest'

import {
  MAX_RATE_KEYS,
  rateLimitKey,
  rateLimited,
  rateLimiterSizeForTests,
} from '@/lib/analytics/ingest'

describe('analytics flood control (audit item 13)', () => {
  it('keys on the IP only, so a new User-Agent gets no fresh budget', () => {
    // The key is derived from the IP alone; nothing else goes in.
    expect(rateLimitKey('203.0.113.9')).toBe(rateLimitKey('203.0.113.9'))
    expect(rateLimitKey('203.0.113.9')).not.toBe(rateLimitKey('203.0.113.10'))
    expect(rateLimitKey('203.0.113.9')).not.toMatch(/203/)
  })

  it('limits one key to 120 events a minute', () => {
    const key = rateLimitKey('198.51.100.1')
    const now = 1_000_000
    let limited = 0
    for (let i = 0; i < 130; i += 1) if (rateLimited(key, now)) limited += 1
    expect(limited).toBe(10)
    expect(rateLimited(key, now + 61_000)).toBe(false) // new window
  })

  it('never holds more than the cap of keys', () => {
    const now = 2_000_000
    for (let i = 0; i < MAX_RATE_KEYS + 500; i += 1) rateLimited(`k${i}`, now)
    expect(rateLimiterSizeForTests()).toBeLessThanOrEqual(MAX_RATE_KEYS)
  })
})
