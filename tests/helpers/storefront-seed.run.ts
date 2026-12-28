/**
 * Child process for tests/helpers/storefrontSeed.ts: creates or deletes the
 * products the storefront e2e tests shop for, and deletes the orders and
 * customers those tests create. Refuses unless the test-database guard ran in
 * the parent (REAL_DATABASE_URL_BEFORE_TESTS is set) and DATABASE_URL differs
 * from it, like seed-user.run.ts.
 */
import { getPayload } from 'payload'

import { applySearchSetup } from '../../scripts/lib/search-setup-sql'

const action = process.argv[2]
const prefix = process.env.E2E_SKU_PREFIX
const shopperEmail = process.env.E2E_SHOPPER_EMAIL
const withScrollList = process.env.E2E_SCROLL_LIST === '1'
const db = process.env.DATABASE_URL

if (!prefix || !/^E2E-[A-Z0-9]+$/.test(prefix) || !/^e2e-shopper-[a-z0-9]+@example\.invalid$/.test(shopperEmail ?? '')) {
  throw new Error('storefront-seed: missing or unexpected E2E_* env')
}
if (process.env.REAL_DATABASE_URL_BEFORE_TESTS === undefined || db === process.env.REAL_DATABASE_URL_BEFORE_TESTS) {
  throw new Error('storefront-seed: refusing to run outside the test-database guard')
}

const { default: config } = await import('../../src/payload.config.js')
const payload = await getPayload({ config })
const context = { skipStorefrontRevalidate: true, skipSkuImageAutoLink: true }

// Database search, as in production. Without it the shop searches a cached
// copy of the catalogue, which may predate this run's products (idempotent).
const pool = (payload.db as unknown as { pool?: { query: (sql: string) => Promise<unknown> } }).pool
if (pool) {
  // Two specs may seed at once, and concurrent CREATE EXTENSION can clash: retry once.
  // Function only, no index: other test processes' schema push would drop it.
  const setup = () => applySearchSetup(pool, { withIndex: false })
  await setup().catch(setup)
}

// Orders reference products and customers, so they go first.
const orders = await payload.find({
  collection: 'orders',
  where: { customerEmail: { equals: shopperEmail } },
  limit: 100,
  depth: 0,
})
for (const order of orders.docs) {
  await payload.delete({ collection: 'order-emails', where: { order: { equals: order.id } }, context })
  await payload.delete({ collection: 'payment-events', where: { order: { equals: order.id } }, context })
  await payload.delete({ collection: 'orders', id: order.id, context })
}
await payload.delete({ collection: 'customers', where: { email: { equals: shopperEmail } }, context })
// This run's products, plus any an earlier crashed run left behind over an hour ago.
await payload.delete({ collection: 'products', where: { sku: { like: `${prefix}-` } }, context })
const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString()
await payload.delete({
  collection: 'products',
  where: { and: [{ sku: { like: 'E2E-' } }, { createdAt: { less_than: stale } }] },
  context,
})
// Categories last: the products that pointed at them are gone by now.
const slugBase = prefix.toLowerCase()
await payload.delete({
  collection: 'categories',
  locale: 'ro',
  where: { slug: { contains: `${slugBase}-` } },
  context,
})
await payload.delete({
  collection: 'categories',
  locale: 'ro',
  where: { and: [{ slug: { contains: 'e2e-' } }, { createdAt: { less_than: stale } }] },
  context,
})

if (action === 'seed') {
  const products = [
    { suffix: 'ZACUSCA', ro: 'Zacuscă de test', da: 'Test-zacuscă', en: 'Test zacusca', price: 25.5, stock: 'in' },
    { suffix: 'SOLDOUT', ro: 'Magiun epuizat de test', da: 'Udsolgt testmagiun', en: 'Sold-out test magiun', price: 30, stock: 'out' },
    { suffix: 'HIDDEN', ro: 'Produs ascuns de test', da: 'Skjult testvare', en: 'Hidden test product', price: 40, stock: 'hidden' },
  ] as const
  for (const p of products) {
    const doc = await payload.create({
      collection: 'products',
      locale: 'ro',
      context,
      data: { sku: `${prefix}-${p.suffix}`, title: p.ro, priceDkk: p.price, unit: 'piece', stockStatus: p.stock },
    })
    for (const locale of ['da', 'en'] as const) {
      await payload.update({ collection: 'products', id: doc.id, locale, context, data: { title: p[locale] } })
    }
  }

  if (withScrollList) {
    // More than one page of the shop (24) in a category of their own, so the
    // endless-scroll spec has a second batch to load. Romanian only: the spec
    // browses /ro.
    const category = await payload.create({
      collection: 'categories',
      locale: 'ro',
      context,
      data: { name: `Derulare ${prefix}`, slug: `${slugBase}-derulare` },
    })
    for (let i = 1; i <= 30; i++) {
      const n = String(i).padStart(2, '0')
      await payload.create({
        collection: 'products',
        locale: 'ro',
        context,
        data: {
          sku: `${prefix}-SCROLL-${n}`,
          title: `Derulare de test ${n}`,
          priceDkk: 10 + i,
          unit: 'piece',
          stockStatus: 'in',
          category: category.id,
        },
      })
    }
  }
}
process.exit(0)
