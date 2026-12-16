import { randomBytes } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import config from '@/payload.config'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Database-backed (pnpm test:db): needs TEST_DATABASE_URL in test.env.local; see
// tests/helpers/test-env.ts.
//
// Access-control matrix (audit AUTHZ-5). Iterates over every collection and
// global in the live config, so a collection added later is covered without
// touching this file: unless it is listed in PUBLIC_READ below, anonymous
// find/create/update/delete must be refused. Assertions check for a 403
// (Forbidden), not just "some error", so a validation error cannot pass for an
// access denial.

/** Collections whose anonymous read is intentional (owner decision AUTHZ-6). */
const PUBLIC_READ = new Set(['media'])
/** Closed to the API even for a signed-in admin. */
const CLOSED_TO_ALL = new Set(['analytics-salts'])
/** Signed-in admins may read; nobody writes through the API. */
const READ_ONLY_FOR_ADMINS = new Set(['analytics-events', 'payment-events'])

const forbidden = { status: 403 }
// Matches nothing real; access is checked before the query runs.
const noDocs = { id: { equals: -1 } }

let payload: Payload
let admin: Record<string, unknown> & { id: number | string; collection: 'users' }
const adminEmail = `access-matrix-${randomBytes(4).toString('hex')}@example.invalid`

type Slug = Parameters<Payload['find']>[0]['collection']
type GlobalSlug = Parameters<Payload['findGlobal']>[0]['slug']

let collectionSlugs: Slug[] = []
let globalSlugs: GlobalSlug[] = []

beforeAll(async () => {
  const payloadConfig = await config
  payload = await getPayload({ config: payloadConfig })
  collectionSlugs = payload.config.collections.map((c) => c.slug as Slug)
  globalSlugs = payload.config.globals.map((g) => g.slug as GlobalSlug)
  const doc = await payload.create({
    collection: 'users',
    data: { email: adminEmail, password: randomBytes(24).toString('base64url') },
  })
  admin = { ...doc, collection: 'users' }
})

afterAll(async () => {
  await payload?.delete({ collection: 'users', where: { email: { equals: adminEmail } } })
})

describe('API access control matrix', () => {
  it('covers every collection and global in the config', () => {
    expect(collectionSlugs.length).toBeGreaterThanOrEqual(11)
    expect(collectionSlugs).toEqual(expect.arrayContaining(['users', 'orders', 'customers', 'media']))
    expect(globalSlugs).toEqual(expect.arrayContaining(['settings', 'about', 'faq', 'contact']))
  })

  describe('anonymous visitor', () => {
    it('cannot find any collection except the public ones', async () => {
      for (const collection of collectionSlugs) {
        const attempt = payload.find({ collection, overrideAccess: false, user: null })
        if (PUBLIC_READ.has(collection)) {
          await expect(attempt, collection).resolves.toHaveProperty('docs')
        } else {
          await expect(attempt, collection).rejects.toMatchObject(forbidden)
        }
      }
    })

    it('cannot create in any collection', async () => {
      for (const collection of collectionSlugs) {
        await expect(
          payload.create({ collection, data: {} as never, overrideAccess: false, user: null }),
          collection,
        ).rejects.toMatchObject(forbidden)
      }
    })

    it('cannot update any collection', async () => {
      for (const collection of collectionSlugs) {
        await expect(
          payload.update({
            collection,
            where: noDocs,
            data: {} as never,
            overrideAccess: false,
            user: null,
          }),
          collection,
        ).rejects.toMatchObject(forbidden)
      }
    })

    it('cannot delete from any collection', async () => {
      for (const collection of collectionSlugs) {
        await expect(
          payload.delete({ collection, where: noDocs, overrideAccess: false, user: null }),
          collection,
        ).rejects.toMatchObject(forbidden)
      }
    })

    it('cannot read or update any global', async () => {
      for (const slug of globalSlugs) {
        await expect(
          payload.findGlobal({ slug, overrideAccess: false, user: null }),
          slug,
        ).rejects.toMatchObject(forbidden)
        await expect(
          payload.updateGlobal({ slug, data: {} as never, overrideAccess: false, user: null }),
          slug,
        ).rejects.toMatchObject(forbidden)
      }
    })
  })

  describe('signed-in admin', () => {
    it('can read every project collection except the closed ones', async () => {
      // Payload's internal collections (payload-kv, payload-preferences, ...)
      // have their own rules; they are covered by the anonymous checks above.
      for (const collection of collectionSlugs.filter((s) => !s.startsWith('payload-'))) {
        const attempt = payload.find({ collection, overrideAccess: false, user: admin })
        if (CLOSED_TO_ALL.has(collection)) {
          await expect(attempt, collection).rejects.toMatchObject(forbidden)
        } else {
          await expect(attempt, collection).resolves.toHaveProperty('docs')
        }
      }
    })

    it('can read every global', async () => {
      for (const slug of globalSlugs) {
        await expect(
          payload.findGlobal({ slug, overrideAccess: false, user: admin }),
          slug,
        ).resolves.toBeTruthy()
      }
    })

    it('cannot touch analytics salts at all', async () => {
      const collection = 'analytics-salts'
      const opts = { overrideAccess: false, user: admin } as const
      await expect(payload.find({ collection, ...opts })).rejects.toMatchObject(forbidden)
      await expect(
        payload.create({ collection, data: { day: '1999-01-01', salt: 'x' }, ...opts }),
      ).rejects.toMatchObject(forbidden)
      await expect(
        payload.update({ collection, where: noDocs, data: { salt: 'x' }, ...opts }),
      ).rejects.toMatchObject(forbidden)
      await expect(payload.delete({ collection, where: noDocs, ...opts })).rejects.toMatchObject(
        forbidden,
      )
    })

    it('cannot write analytics events or payment events through the API', async () => {
      const opts = { overrideAccess: false, user: admin } as const
      for (const collection of [...READ_ONLY_FOR_ADMINS] as Slug[]) {
        await expect(
          payload.create({ collection, data: {} as never, ...opts }),
          collection,
        ).rejects.toMatchObject(forbidden)
        await expect(
          payload.update({ collection, where: noDocs, data: {} as never, ...opts }),
          collection,
        ).rejects.toMatchObject(forbidden)
        await expect(
          payload.delete({ collection, where: noDocs, ...opts }),
          collection,
        ).rejects.toMatchObject(forbidden)
      }
    })
  })
})
