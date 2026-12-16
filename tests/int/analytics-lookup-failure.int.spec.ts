import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Product lookup fails with a transient DB error (review REV-5): add_to_cart is
// dropped and the log says so; other events are stored without a product link.

type CreateArgs = { collection: string; data: Record<string, unknown> }
const created: CreateArgs[] = []
const payloadMock = {
  find: vi.fn(async (args: { collection: string }) => {
    if (args.collection === 'analytics-salts') return { docs: [{ salt: 'test-salt' }] }
    if (args.collection === 'products') throw new Error('Connection terminated unexpectedly')
    return { docs: [] }
  }),
  create: vi.fn(async (args: CreateArgs) => {
    created.push(args)
    return args.data
  }),
}
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => payloadMock }))

const { ingest } = await import('@/lib/analytics/ingest')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36'
let ip = 0
const headers = () => {
  ip += 1
  return new Headers({ 'user-agent': UA, 'x-forwarded-for': `198.51.100.${ip}`, host: 'shop.example' })
}

let warn: { mock: { calls: unknown[][] }; mockRestore: () => void }
beforeEach(() => {
  created.length = 0
  payloadMock.create.mockClear()
  delete process.env.ANALYTICS_INGEST_DISABLED
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

const logged = () => warn.mock.calls.map((args: unknown[]) => args.map(String).join(' ')).join('\n')

describe('analytics ingest when the product lookup fails', () => {
  it('drops add_to_cart and logs that it was dropped', async () => {
    const result = await ingest(
      { type: 'add_to_cart', path: '/ro/shop', productSku: 'SKU-BLIP-1' },
      headers(),
      'shop.example',
    )
    expect(result).toEqual({ stored: false, reason: 'error' })
    expect(payloadMock.create).not.toHaveBeenCalled()
    expect(logged()).toMatch(/add_to_cart dropped/)
    expect(logged()).not.toMatch(/storing event/)
  })

  it('stores a product pageview without a product link and says so', async () => {
    const result = await ingest(
      { type: 'pageview', path: '/ro/produs/SKU-BLIP-2' },
      headers(),
      'shop.example',
    )
    expect(result).toEqual({ stored: true })
    expect(created[0]?.data).toMatchObject({ type: 'pageview', product: null })
    expect(logged()).toMatch(/storing event without product link: product lookup failed/)
  })
})
