import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Admin API routes never return raw error text (audit SUPPLY-15). Payload,
// next/headers and the work functions are mocked; each work function throws a
// driver-style error whose text must stay in the server log.

const SECRET_TEXT = 'relation "orders" does not exist: select "customer_email" from orders'

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/payload', () => ({
  getPayloadClient: async () => ({ auth: async () => ({ user: { id: 1 } }) }),
}))
vi.mock('@/lib/export-products', () => ({
  buildProductExportWorkbook: async () => {
    throw new Error(SECRET_TEXT)
  },
}))
vi.mock('@/lib/analytics/purge', () => ({
  purgeAnalytics: async () => {
    throw new Error(SECRET_TEXT)
  },
  getRetentionStatus: async () => ({}),
}))
vi.mock('@/lib/sync-orphan-blob-media', () => ({
  syncOrphanBlobMedia: async () => {
    throw new Error(SECRET_TEXT)
  },
}))
vi.mock('@/lib/import-products', () => {
  class ImportFileError extends Error {}
  return {
    ImportFileError,
    importProductsFromBuffer: async (_p: unknown, file: { filename: string }) => {
      if (file.filename.startsWith('bad-cell')) throw new ImportFileError('Row 3: price is not a number')
      throw new Error(SECRET_TEXT)
    },
  }
})

let errorLog: { mock: { calls: unknown[][] }; mockRestore: () => void }

beforeEach(() => {
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  errorLog.mockRestore()
})

function importRequest(filename: string) {
  const form = new FormData()
  form.set('file', new File(['sku,price\nA,1'], filename))
  return new Request('http://localhost:3000/api/admin/import-products', { method: 'POST', body: form })
}

async function expectGeneric(response: Response, publicMessage: string) {
  expect(response.status).toBe(500)
  const body = (await response.json()) as { error: string; errorId: string }
  expect(JSON.stringify(body)).not.toContain('orders')
  expect(body.error).toContain(publicMessage)
  expect(body.errorId).toMatch(/^[0-9a-f]{8}$/)
  expect(body.error).toContain(body.errorId)
  // The details are logged server-side, tagged with the same id.
  const logged = errorLog.mock.calls.map((args: unknown[]) => args.map(String).join(' ')).join('\n')
  expect(logged).toContain(body.errorId)
  expect(logged).toContain(SECRET_TEXT)
}

describe('admin API error responses', () => {
  it('export-products', async () => {
    const { GET } = await import('@/app/api/admin/export-products/route')
    await expectGeneric(await GET(), 'Export failed')
  })

  it('purge-analytics', async () => {
    const { POST } = await import('@/app/api/admin/purge-analytics/route')
    await expectGeneric(await POST(), 'Purge failed')
  })

  it('sync-blob-media', async () => {
    const { POST } = await import('@/app/api/admin/sync-blob-media/route')
    const request = new Request('http://localhost:3000/api/admin/sync-blob-media', { method: 'POST' })
    await expectGeneric(await POST(request), 'Sync failed')
  })

  it('import-products: unexpected errors are generic', async () => {
    const { POST } = await import('@/app/api/admin/import-products/route')
    await expectGeneric(await POST(importRequest('products.csv')), 'Import failed')
  })

  it('import-products: problems in the file keep their merchant-facing message', async () => {
    const { POST } = await import('@/app/api/admin/import-products/route')
    const response = await POST(importRequest('bad-cell.csv'))
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ error: 'Row 3: price is not a number' })
  })
})
