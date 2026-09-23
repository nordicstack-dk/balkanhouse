import 'dotenv/config'
import assert from 'node:assert/strict'

import { getPayloadClient } from '../src/lib/payload'
import {
  getDailySeries,
  getDevices,
  getFunnel,
  getRepeatCustomers,
  getTopPages,
  getTopProducts,
  getTrafficSources,
  getTrafficSummary,
  rangeForDays,
} from '../src/lib/analytics/queries'

/**
 * Exercises every dashboard query against real Postgres, using fixtures created
 * inside a transaction that is ALWAYS rolled back. The database is left exactly
 * as it was found — no schema change and no rows persist.
 */

const payload = await getPayloadClient()
const db = payload.db as unknown as {
  pool: {
    connect: () => Promise<{
      query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>
      release: () => void
    }>
  }
}

const realPool = db.pool
const client = await db.pool.connect()

let failures = 0
const check = (name: string, fn: () => void) => {
  try {
    fn()
    console.log(`  ok  ${name}`)
  } catch (err) {
    failures++
    console.error(`  FAIL ${name}: ${(err as Error).message}`)
  }
}

try {
  await client.query('BEGIN')

  // Route the query layer through the transaction client so it sees the
  // fixtures and nothing it does can escape the rollback.
  ;(db as unknown as { pool: unknown }).pool = {
    query: (text: string, params?: unknown[]) => client.query(text, params),
  }

  // TEMP tables shadow the real ones for this session only, and `search_path`
  // puts them first — so the fixtures are isolated from whatever production
  // data the real table holds, while `products` and `orders` still resolve to
  // the genuine tables in `public`. Columns are typed `text` where the real
  // schema uses enums, which exercises the `::text` casts the queries rely on.
  await client.query(`
    CREATE TEMP TABLE analytics_events (
      id serial PRIMARY KEY,
      type text NOT NULL,
      occurred_at timestamptz NOT NULL,
      visitor_hash text NOT NULL,
      view_id text,
      path text NOT NULL,
      page_type text NOT NULL,
      locale text,
      product_id integer,
      duration_ms numeric,
      referrer_host text,
      country text,
      device_type text,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    ) ON COMMIT DROP
  `)
  await client.query(`SET LOCAL search_path TO pg_temp, public`)

  const productRow = await client.query(`SELECT id FROM products ORDER BY id LIMIT 1`)
  const productId = productRow.rows[0]?.id
  assert.ok(productId, 'need at least one product in the catalogue to test the join')

  // Two days back, so everything lands inside a 7-day range.
  const base = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  const at = (minutes: number) => new Date(base.getTime() + minutes * 60_000).toISOString()

  const rows: Array<[string, string, string, string, string, number | null, number | null]> = [
    // visitor A, session 1 — the full funnel
    ['pageview', at(0), 'aaa', '/', 'home', null, 5000],
    ['pageview', at(1), 'aaa', '/produs/SKU1', 'product', productId as number, 30000],
    ['add_to_cart', at(2), 'aaa', '/produs/SKU1', 'product', productId as number, null],
    ['pageview', at(3), 'aaa', '/checkout', 'checkout', null, 10000],
    ['order_placed', at(4), 'aaa', '/checkout/confirmation', 'confirmation', null, null],
    // visitor A, session 2 — 90 minutes later, so a new session, and a bounce
    ['pageview', at(90), 'aaa', '/', 'home', null, 3000],
    // visitor B — single product view, a bounce
    ['pageview', at(60), 'bbb', '/produs/SKU1', 'product', productId as number, 20000],
  ]

  for (const [type, occurredAt, hash, path, pageType, product, duration] of rows) {
    await client.query(
      `INSERT INTO analytics_events
         (type, occurred_at, visitor_hash, path, page_type, locale, product_id, duration_ms, country, device_type)
       VALUES ($1, $2, $3, $4, $5, 'ro', $6, $7, 'DK', 'desktop')`,
      [type, occurredAt, hash, path, pageType, product, duration],
    )
  }

  const range = rangeForDays(7)

  console.log('\ngetTrafficSummary')
  const summary = await getTrafficSummary(range)
  check('2 visitors', () => assert.equal(summary.visitors, 2))
  check('5 page views (add_to_cart and order_placed are not views)', () => assert.equal(summary.pageviews, 5))
  check('3 sessions (30-min gap split)', () => assert.equal(summary.sessions, 3))
  check('bounce rate 2/3', () => assert.ok(Math.abs(summary.bounceRate - 2 / 3) < 1e-9))
  check('avg session 22.67s', () => assert.ok(Math.abs(summary.avgSessionSeconds - 68 / 3) < 1e-6))
  check('avg page 13.6s', () => assert.ok(Math.abs(summary.avgPageSeconds - 13.6) < 1e-6))
  check('1 same-day return', () => assert.equal(summary.returnedSameDay, 1))

  console.log('\ngetDailySeries')
  const series = await getDailySeries(range)
  check('zero-filled to 8 points', () => assert.equal(series.length, 8))
  const busiest = series.find((point) => point.pageviews > 0)
  check('busy day has 2 visitors', () => assert.equal(busiest?.visitors, 2))
  check('busy day has 5 views', () => assert.equal(busiest?.pageviews, 5))
  check('busy day has 3 sessions', () => assert.equal(busiest?.sessions, 3))
  check('quiet days are present as zeros', () =>
    assert.ok(series.some((point) => point.pageviews === 0)))

  console.log('\ngetTopPages')
  const pages = await getTopPages(range)
  const product = pages.find((page) => page.path === '/produs/SKU1')
  const home = pages.find((page) => page.path === '/')
  check('product page: 2 views, 2 visitors, 25s', () => {
    assert.equal(product?.pageviews, 2)
    assert.equal(product?.visitors, 2)
    assert.ok(Math.abs((product?.avgSeconds ?? 0) - 25) < 1e-6)
  })
  check('home: 2 views, 1 visitor, 4s', () => {
    assert.equal(home?.pageviews, 2)
    assert.equal(home?.visitors, 1)
    assert.ok(Math.abs((home?.avgSeconds ?? 0) - 4) < 1e-6)
  })

  console.log('\ngetTopProducts')
  const products = await getTopProducts(range, 'ro')
  check('one product ranked', () => assert.equal(products.length, 1))
  check('2 views, 1 add, 50% cart rate', () => {
    assert.equal(products[0]?.views, 2)
    assert.equal(products[0]?.addToCarts, 1)
    assert.ok(Math.abs((products[0]?.cartRate ?? 0) - 0.5) < 1e-9)
  })
  check('title resolved from the catalogue', () => assert.ok((products[0]?.title ?? '').length > 0))

  console.log('\ngetFunnel')
  const funnel = await getFunnel(range)
  const step = (key: string) => funnel.find((entry) => entry.key === key)?.sessions
  check('visited 3', () => assert.equal(step('visited'), 3))
  check('viewed product 2', () => assert.equal(step('viewed_product'), 2))
  check('added to cart 1', () => assert.equal(step('added_to_cart'), 1))
  check('reached checkout 1', () => assert.equal(step('reached_checkout'), 1))
  check('ordered 1', () => assert.equal(step('ordered'), 1))

  console.log('\nbreakdowns')
  const devices = await getDevices(range)
  check('desktop, 2 visitors', () => {
    assert.equal(devices[0]?.label, 'desktop')
    assert.equal(devices[0]?.visitors, 2)
  })
  const sources = await getTrafficSources(range)
  check('null referrer labelled Direct', () => assert.equal(sources[0]?.label, 'Direct / none'))

  console.log('\ngetRepeatCustomers (against real orders)')
  const repeat = await getRepeatCustomers(rangeForDays(90))
  check('returns coherent shape', () => {
    assert.ok(Number.isFinite(repeat.ordersInRange))
    assert.ok(repeat.repeatOrders <= repeat.ordersInRange)
    assert.ok(repeat.repeatRate >= 0 && repeat.repeatRate <= 1)
  })
  console.log(`      (last 90 days: ${repeat.ordersInRange} orders, ${repeat.repeatOrders} repeat)`)
} finally {
  await client.query('ROLLBACK')
  client.release()
  ;(db as unknown as { pool: unknown }).pool = realPool
}

console.log(failures === 0 ? '\nALL QUERY CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
