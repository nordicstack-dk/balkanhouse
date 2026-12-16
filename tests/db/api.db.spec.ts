import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'

// Database-backed (pnpm test:db): needs TEST_DATABASE_URL in test.env.local; see
// tests/helpers/test-env.ts. Replaces the old `toBeDefined()` smoke test.
let payload: Payload

describe('API access control', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
  })

  it('refuses anonymous reads of orders', async () => {
    await expect(
      payload.find({ collection: 'orders', overrideAccess: false, user: null }),
    ).rejects.toThrow()
  })

  it('refuses anonymous reads of customers', async () => {
    await expect(
      payload.find({ collection: 'customers', overrideAccess: false, user: null }),
    ).rejects.toThrow()
  })
})
