import { afterEach, describe, it, expect } from 'vitest'

import { DEFAULT_RETENTION_DAYS, isRangeDays, retentionDays } from '@/lib/analytics/contracts'
import { currentSaltDay } from '@/lib/analytics/visitor-hash'
import { formatCount, formatDuration, formatPercent } from '@/components/admin/statistics/theme'

describe('retentionDays', () => {
  const original = process.env.ANALYTICS_RETENTION_DAYS

  afterEach(() => {
    if (original === undefined) delete process.env.ANALYTICS_RETENTION_DAYS
    else process.env.ANALYTICS_RETENTION_DAYS = original
  })

  it('defaults to the documented window', () => {
    delete process.env.ANALYTICS_RETENTION_DAYS
    expect(retentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('accepts a configured window', () => {
    process.env.ANALYTICS_RETENTION_DAYS = '30'
    expect(retentionDays()).toBe(30)
  })

  it('falls back on nonsense rather than disabling the purge', () => {
    // A zero or negative window would make the cron delete everything, and a
    // non-numeric one would make it delete nothing — both worse than the default.
    process.env.ANALYTICS_RETENTION_DAYS = '0'
    expect(retentionDays()).toBe(DEFAULT_RETENTION_DAYS)
    process.env.ANALYTICS_RETENTION_DAYS = 'forever'
    expect(retentionDays()).toBe(DEFAULT_RETENTION_DAYS)
  })

  it('caps the window at a year, so the privacy notice stays true', () => {
    process.env.ANALYTICS_RETENTION_DAYS = '4000'
    expect(retentionDays()).toBe(365)
  })
})

describe('isRangeDays', () => {
  it('accepts only the offered ranges', () => {
    expect(isRangeDays(7)).toBe(true)
    expect(isRangeDays('30')).toBe(true)
    expect(isRangeDays(365)).toBe(false)
    expect(isRangeDays('drop table')).toBe(false)
  })
})

describe('currentSaltDay', () => {
  it('buckets by UTC day so racing instances agree', () => {
    expect(currentSaltDay(new Date('2026-09-22T23:59:59Z'))).toBe('2026-09-22')
    expect(currentSaltDay(new Date('2026-09-23T00:00:01Z'))).toBe('2026-09-23')
  })
})

describe('dashboard formatters', () => {
  it('formats counts with thousands separators', () => {
    expect(formatCount(0)).toBe('0')
    expect(formatCount(1284)).toBe('1,284')
  })

  it('keeps a decimal on small percentages so they do not round to zero', () => {
    expect(formatPercent(0.5)).toBe('50%')
    expect(formatPercent(0.023)).toBe('2.3%')
    expect(formatPercent(0)).toBe('0%')
  })

  it('formats durations compactly', () => {
    expect(formatDuration(0)).toBe('—')
    expect(formatDuration(47)).toBe('47s')
    expect(formatDuration(192)).toBe('3m 12s')
    expect(formatDuration(180)).toBe('3m')
  })
})
