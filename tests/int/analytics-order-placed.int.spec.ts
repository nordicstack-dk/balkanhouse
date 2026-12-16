import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mocked Payload: one daily salt, one product (SKU-1 → id 7), and a spy on the
// analytics-events writes.
type CreateArgs = { collection: string; data: Record<string, unknown> }
const created: CreateArgs[] = []
const payloadMock = {
  find: vi.fn(async (args: { collection: string; where?: { sku?: { equals: string } } }) => {
    if (args.collection === 'analytics-salts') return { docs: [{ salt: 'test-salt' }] }
    if (args.collection === 'products') {
      return { docs: args.where?.sku?.equals === 'SKU-1' ? [{ id: 7 }] : [] }
    }
    return { docs: [] }
  }),
  create: vi.fn(async (args: CreateArgs) => {
    created.push(args)
    return args.data
  }),
}
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => payloadMock }))

const { ingest } = await import('@/lib/analytics/ingest')
const { recordOrderPlaced } = await import('@/lib/analytics/server-events')
const { siteHostFromHeaders } = await import('@/lib/analytics/request')
const { POST: collect } = await import('@/app/api/analytics/collect/route')
const { createOrder } = await import('@/lib/orders/create-order')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'
let ipCounter = 0
function browserHeaders(extra: Record<string, string> = {}) {
  ipCounter += 1
  return new Headers({
    'user-agent': UA,
    'x-forwarded-for': `203.0.113.${ipCounter % 250}`,
    host: 'shop.example',
    ...extra,
  })
}

beforeEach(() => {
  created.length = 0
  payloadMock.create.mockClear()
  delete process.env.ANALYTICS_INGEST_DISABLED
})
afterEach(() => {
  delete process.env.ANALYTICS_INGEST_DISABLED
})

describe('collect endpoint no longer accepts order_placed (security review INPUT-6)', () => {
  it('rejects a beacon order_placed without writing anything', async () => {
    const result = await ingest(
      { type: 'order_placed', path: '/ro/checkout/confirmation' },
      browserHeaders(),
      'shop.example',
    )
    expect(result).toEqual({ stored: false, reason: 'invalid' })
    expect(payloadMock.create).not.toHaveBeenCalled()
  })

  it('stores add_to_cart only for a SKU that exists', async () => {
    const forged = await ingest(
      { type: 'add_to_cart', path: '/ro/shop', productSku: 'NOPE-404' },
      browserHeaders(),
      'shop.example',
    )
    expect(forged).toEqual({ stored: false, reason: 'invalid' })
    expect(payloadMock.create).not.toHaveBeenCalled()

    const real = await ingest(
      { type: 'add_to_cart', path: '/ro/shop', productSku: 'SKU-1' },
      browserHeaders(),
      'shop.example',
    )
    expect(real).toEqual({ stored: true })
    expect(created[0]?.data).toMatchObject({ type: 'add_to_cart', product: 7 })
  })

  it('still stores pageviews', async () => {
    const result = await ingest({ type: 'pageview', path: '/ro/shop' }, browserHeaders(), 'shop.example')
    expect(result).toEqual({ stored: true })
  })
})

describe('recordOrderPlaced (server-side order_placed, INPUT-6)', () => {
  it('writes exactly one order_placed row with no order data in it', async () => {
    const result = await recordOrderPlaced(browserHeaders(), { locale: 'ro' })
    expect(result).toEqual({ stored: true })
    expect(created).toHaveLength(1)
    const row = created[0]
    expect(row.collection).toBe('analytics-events')
    expect(row.data).toMatchObject({
      type: 'order_placed',
      path: '/checkout/confirmation',
      pageType: 'confirmation',
      locale: 'ro',
      product: null,
      viewId: null,
      referrerHost: null,
      deviceType: 'desktop',
    })
    expect(row.data.visitorHash).toMatch(/^[0-9a-f]{32}$/)
    // Privacy: only the analytics columns, no IP/UA/order fields.
    expect(Object.keys(row.data).sort()).toEqual(
      [
        'country',
        'deviceType',
        'locale',
        'occurredAt',
        'pageType',
        'path',
        'product',
        'referrerHost',
        'type',
        'viewId',
        'visitorHash',
      ].sort(),
    )
    expect(JSON.stringify(row.data)).not.toMatch(/203\.0\.113|Mozilla/)
  })

  it('hashes the visitor exactly as the collect beacon does, so the funnel still joins', async () => {
    const headers = browserHeaders({ host: 'shop.example:443' })
    await collect(
      new Request('http://internal-bind-host:3000/api/analytics/collect', {
        method: 'POST',
        headers,
        body: JSON.stringify({ type: 'pageview', path: '/ro/checkout' }),
      }),
    )
    await recordOrderPlaced(headers, { locale: 'ro' })
    expect(created).toHaveLength(2)
    expect(created[0].data.visitorHash).toBe(created[1].data.visitorHash)
  })

  it('honours opt-out signals, bot filtering and the kill switch', async () => {
    expect(await recordOrderPlaced(browserHeaders({ 'sec-gpc': '1' }))).toMatchObject({
      reason: 'opted_out',
    })
    expect(await recordOrderPlaced(browserHeaders({ dnt: '1' }))).toMatchObject({
      reason: 'opted_out',
    })
    expect(await recordOrderPlaced(browserHeaders({ 'user-agent': 'curl/8.0' }))).toMatchObject({
      reason: 'bot',
    })
    process.env.ANALYTICS_INGEST_DISABLED = 'true'
    expect(await recordOrderPlaced(browserHeaders())).toMatchObject({ reason: 'disabled' })
    expect(payloadMock.create).not.toHaveBeenCalled()
  })

  it('never throws when the write fails', async () => {
    payloadMock.create.mockRejectedValueOnce(new Error('db down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(recordOrderPlaced(browserHeaders())).resolves.toEqual({
      stored: false,
      reason: 'error',
    })
  })
})

describe('siteHostFromHeaders', () => {
  it('takes the Host header without port, falling back when missing', () => {
    expect(siteHostFromHeaders(new Headers({ host: 'Shop.Example:3000' }))).toBe('shop.example')
    expect(siteHostFromHeaders(new Headers({ host: '[::1]:3000' }))).toBe('[::1]')
    expect(siteHostFromHeaders(new Headers(), 'fallback.test')).toBe('fallback.test')
  })
})

describe('createOrder records order_placed once per created order (INPUT-6)', () => {
  const customer = {
    firstName: 'Ana',
    lastName: 'Pop',
    email: 'ana@example.invalid',
    phone: '+45 11 22 33 44',
    shippingMethod: 'pickup' as const,
    privacyConsent: true,
  }
  const orderPayload = () => ({
    find: vi.fn(async (args: { collection: string }) => {
      if (args.collection === 'products') {
        return {
          docs: [{ id: 1, sku: 'SKU-1', title: 'T', unit: 'piece', priceDkk: 25, stockStatus: 'in' }],
        }
      }
      return { docs: [] }
    }),
    findGlobal: vi.fn(async () => ({})),
    create: vi.fn(async (args: { collection: string; data: Record<string, unknown> }) =>
      args.collection === 'orders' ? { id: 10, ...args.data } : { id: 99 },
    ),
    update: vi.fn(async () => ({})),
  })

  it('tracks a created order exactly once', async () => {
    const track = vi.fn(async () => undefined)
    const result = await createOrder(
      { customer, items: [{ productId: 1, quantity: 1 } as never], locale: 'ro' },
      { payload: orderPayload() as never, getPromotions: async () => [], trackOrderPlaced: track },
    )
    expect(result.ok).toBe(true)
    expect(track).toHaveBeenCalledTimes(1)
  })

  it('does not track a rejected order', async () => {
    const track = vi.fn(async () => undefined)
    const result = await createOrder(
      { customer: { ...customer, email: 'not-an-email' }, items: [{ productId: 1, quantity: 1 } as never] },
      { payload: orderPayload() as never, getPromotions: async () => [], trackOrderPlaced: track },
    )
    expect(result.ok).toBe(false)
    expect(track).not.toHaveBeenCalled()
  })

  it('a failing analytics write does not fail the order', async () => {
    const track = vi.fn(async () => {
      throw new Error('analytics down')
    })
    const result = await createOrder(
      { customer, items: [{ productId: 1, quantity: 1 } as never], locale: 'ro' },
      { payload: orderPayload() as never, getPromotions: async () => [], trackOrderPlaced: track },
    )
    expect(result.ok).toBe(true)
    expect(track).toHaveBeenCalledTimes(1)
  })

  it('records nothing outside a request scope when no tracker is injected', async () => {
    const result = await createOrder(
      { customer, items: [{ productId: 1, quantity: 1 } as never], locale: 'ro' },
      { payload: orderPayload() as never, getPromotions: async () => [] },
    )
    expect(result.ok).toBe(true)
    expect(payloadMock.create).not.toHaveBeenCalled()
  })
})
