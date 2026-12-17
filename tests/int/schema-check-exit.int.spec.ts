import { describe, expect, it } from 'vitest'

import { exitAfter } from '../../scripts/lib/schema-check'

describe('exitAfter (db:check / db:push timeout)', () => {
  it('keeps the process alive, so a slow config load cannot end the script silently with exit 0', () => {
    const timer = exitAfter(60_000, 'test')
    try {
      expect(timer.hasRef()).toBe(true)
    } finally {
      clearTimeout(timer)
    }
  })
})
