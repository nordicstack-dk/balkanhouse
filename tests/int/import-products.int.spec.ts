import { describe, it, expect, vi } from 'vitest'

import { describeChanges, importProductsFromBuffer, readRowsFromBuffer } from '@/lib/import-products'
import { hasAtMostTwoDecimals } from '@/lib/pricing'

const existingProduct = {
  id: 11,
  sku: 'SKU-1',
  priceDkk: 20,
  unit: 'kg',
  stockStatus: 'low',
  allergens: ['milk'],
  images: [1],
  title: { en: 'English only' }, // saved under the en admin locale: no ro title
}

/** Payload stub: one existing product; records every write. */
function mockPayload(opts: { failSku?: string } = {}) {
  const writes: { op: string; collection: string; data: Record<string, unknown>; locale?: string }[] = []
  return {
    writes,
    find: vi.fn(async (args: { collection: string; where?: { sku?: { in: string[] } } }) => {
      if (args.collection === 'products') {
        const skus = args.where?.sku?.in ?? []
        return { docs: skus.includes('SKU-1') ? [existingProduct] : [] }
      }
      return { docs: [] }
    }),
    update: vi.fn(async (args: { collection: string; data: Record<string, unknown>; locale?: string }) => {
      writes.push({ op: 'update', ...args })
      return {}
    }),
    create: vi.fn(async (args: { collection: string; data: Record<string, unknown>; locale?: string }) => {
      if (opts.failSku && args.data.sku === opts.failSku) throw new Error('The following field is invalid: title')
      writes.push({ op: 'create', ...args })
      return { id: 99 }
    }),
  }
}

const csv = (body: string) => ({ buffer: Buffer.from(body, 'utf8'), filename: 'sheet.csv' })

describe('import keeps blank cells on existing SKUs (audit item 22)', () => {
  it('a price-only row changes only the price', async () => {
    const payload = mockPayload()
    const result = await importProductsFromBuffer(
      payload as never,
      csv('sku,price_dkk\nSKU-1,22.50\n'),
    )
    expect(result.updated).toBe(1)
    const roWrite = payload.writes.find((w) => w.op === 'update' && w.locale === 'ro')!
    expect(roWrite.data.priceDkk).toBe(22.5)
    expect('unit' in roWrite.data).toBe(false)
    expect('stockStatus' in roWrite.data).toBe(false)
    expect('allergens' in roWrite.data).toBe(false)
  })

  it('new rows still get the safe defaults (piece, hidden, no allergens)', async () => {
    const payload = mockPayload()
    await importProductsFromBuffer(payload as never, csv('sku,title_ro,price_dkk\nNEW-1,Nou,5\n'))
    const created = payload.writes.find((w) => w.op === 'create')!
    expect(created.data).toMatchObject({ unit: 'piece', stockStatus: 'hidden', allergens: [] })
  })

  it('an explicit "none" still clears allergens', async () => {
    const payload = mockPayload()
    await importProductsFromBuffer(payload as never, csv('sku,price_dkk,allergens\nSKU-1,20,none\n'))
    const roWrite = payload.writes.find((w) => w.op === 'update' && w.locale === 'ro')!
    expect(roWrite.data.allergens).toEqual([])
  })

  it('the dry run shows old → new for existing SKUs', async () => {
    const payload = mockPayload()
    const result = await importProductsFromBuffer(
      payload as never,
      csv('sku,price_dkk,stock_status\nSKU-1,25,hidden\nNEW-1,5,\n'),
      { dryRun: true },
    )
    const [existing, fresh] = result.preview!
    expect(existing.existing).toBe(true)
    expect(existing.changes).toEqual(['price 20 → 25', 'status low → hidden'])
    expect(fresh.existing).toBe(false)
    expect(payload.update).not.toHaveBeenCalled()
  })

  it('describeChanges lists nothing for an unchanged row', () => {
    expect(
      describeChanges({ priceDkk: 20, title: {} }, { priceDkk: 20, unit: 'kg' }),
    ).toEqual([])
  })
})

describe('row errors and the missing ro title (audit item 23)', () => {
  it('repairs a missing Romanian title from another locale on update', async () => {
    const payload = mockPayload()
    await importProductsFromBuffer(payload as never, csv('sku,price_dkk\nSKU-1,20\n'))
    const roWrite = payload.writes.find((w) => w.op === 'update' && w.locale === 'ro')!
    expect(roWrite.data.title).toBe('English only')
  })

  it('reports a failing row with its number and SKU and writes the others', async () => {
    const payload = mockPayload({ failSku: 'BAD-1' })
    const result = await importProductsFromBuffer(
      payload as never,
      csv('sku,title_ro,price_dkk\nBAD-1,X,5\nGOOD-1,Y,6\n'),
    )
    expect(result.errors).toEqual([
      { row: 2, sku: 'BAD-1', error: 'The following field is invalid: title' },
    ])
    expect(result.created).toBe(1)
  })

  it('rejects a bad cell as a file error with the row number', async () => {
    const payload = mockPayload()
    await expect(
      importProductsFromBuffer(payload as never, csv('sku,price_dkk\nA,12.345\n')),
    ).rejects.toThrow('Row 2: price_dkk "12.345" has more than 2 decimals')
  })
})

describe('CSV parsing (audit item 24)', () => {
  it('handles quoted commas, escaped quotes, a BOM and diacritics', async () => {
    const rows = await readRowsFromBuffer(
      Buffer.from('\uFEFFsku,title_ro,price_dkk\n0123,"Brânză, telemea 400 g",42.50\nB2,"Zacuscă ""de casă""",19.95\n', 'utf8'),
      'x.csv',
    )
    expect(rows).toEqual([
      { sku: '0123', title_ro: 'Brânză, telemea 400 g', price_dkk: '42.50' },
      { sku: 'B2', title_ro: 'Zacuscă "de casă"', price_dkk: '19.95' },
    ])
  })

  it('handles semicolon-separated files and decimal commas', async () => {
    const rows = await readRowsFromBuffer(Buffer.from('sku;title_ro;price_dkk\nC3;Țuică;99,50\n'), 'y.csv')
    expect(rows).toEqual([{ sku: 'C3', title_ro: 'Țuică', price_dkk: '99,50' }])
  })
})

describe('price precision (audit item 10)', () => {
  it('accepts øre precision and rejects a third decimal', () => {
    expect(hasAtMostTwoDecimals(49.95)).toBe(true)
    expect(hasAtMostTwoDecimals(0.1 + 0.2)).toBe(true)
    expect(hasAtMostTwoDecimals(12.345)).toBe(false)
  })
})
