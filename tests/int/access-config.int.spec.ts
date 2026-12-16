import { describe, expect, it, vi } from 'vitest'

// Orders pulls in lib code that imports the full Payload config; this spec
// only needs the collection objects, so keep buildConfig out of the run.
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))

import { anyone, authenticated, nobody } from '@/access'
import { AnalyticsEvents } from '@/collections/AnalyticsEvents'
import { AnalyticsSalts } from '@/collections/AnalyticsSalts'
import { Categories } from '@/collections/Categories'
import { Customers } from '@/collections/Customers'
import { Media } from '@/collections/Media'
import { OrderEmails } from '@/collections/OrderEmails'
import { Orders } from '@/collections/Orders'
import { PaymentEvents } from '@/collections/PaymentEvents'
import { Products } from '@/collections/Products'
import { Promotions } from '@/collections/Promotions'
import { Users } from '@/collections/Users'
import { About } from '@/globals/About'
import { Contact } from '@/globals/Contact'
import { Faq } from '@/globals/Faq'
import { Settings } from '@/globals/Settings'

// Config-level access rules (audit AUTHZ-5): every collection and global states
// its access explicitly. The database-backed matrix in tests/db/api.db.spec.ts
// checks the same rules through Payload itself.

type AccessFn = (args: { req: { user: unknown } }) => unknown
const anon = { req: { user: null } }
const signedIn = { req: { user: { id: 1, collection: 'users' } } }

const collections = [
  AnalyticsEvents,
  AnalyticsSalts,
  Categories,
  Customers,
  Media,
  OrderEmails,
  Orders,
  PaymentEvents,
  Products,
  Promotions,
  Users,
]
const globals = [About, Contact, Faq, Settings]

function rule(access: unknown, op: string): AccessFn {
  const fn = (access as Record<string, unknown> | undefined)?.[op]
  if (typeof fn !== 'function') throw new Error(`access.${op} is not set explicitly`)
  return fn as AccessFn
}

describe('access helpers', () => {
  it('authenticated allows only a signed-in user', () => {
    expect(authenticated(anon as never)).toBe(false)
    expect(authenticated(signedIn as never)).toBe(true)
  })
  it('anyone and nobody are constant', () => {
    expect(anyone()).toBe(true)
    expect(nobody()).toBe(false)
  })
})

describe('collection access is explicit', () => {
  for (const collection of collections) {
    it(`${collection.slug}: read/create/update/delete are set and closed to anonymous users`, () => {
      for (const op of ['read', 'create', 'update', 'delete']) {
        const allowed = rule(collection.access, op)(anon)
        if (collection.slug === 'media' && op === 'read') {
          expect(allowed, `${collection.slug}.${op}`).toBe(true)
        } else {
          expect(allowed, `${collection.slug}.${op}`).toBeFalsy()
        }
      }
    })
  }

  it('analytics salts are closed even to signed-in admins', () => {
    for (const op of ['read', 'create', 'update', 'delete']) {
      expect(rule(AnalyticsSalts.access, op)(signedIn)).toBe(false)
    }
  })

  it('analytics and payment events are read-only for signed-in admins', () => {
    for (const c of [AnalyticsEvents, PaymentEvents]) {
      expect(rule(c.access, 'read')(signedIn)).toBe(true)
      for (const op of ['create', 'update', 'delete']) {
        expect(rule(c.access, op)(signedIn), `${c.slug}.${op}`).toBe(false)
      }
    }
  })

  it('users also set admin and unlock explicitly', () => {
    for (const op of ['admin', 'unlock']) {
      expect(rule(Users.access, op)(anon)).toBe(false)
      expect(rule(Users.access, op)(signedIn)).toBe(true)
    }
  })
})

describe('global access is explicit', () => {
  for (const global of globals) {
    it(`${global.slug}: read/update are set and closed to anonymous users`, () => {
      for (const op of ['read', 'update']) {
        expect(rule(global.access, op)(anon), `${global.slug}.${op}`).toBe(false)
        expect(rule(global.access, op)(signedIn), `${global.slug}.${op}`).toBe(true)
      }
    })
  }
})
