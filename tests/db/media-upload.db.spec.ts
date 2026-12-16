import { getPayload, type Payload } from 'payload'

import { beforeAll, describe, expect, it } from 'vitest'

// Database-backed (pnpm test:db). Media accepts raster images only (SUPPLY-5 /
// INPUT-4). Blob storage is switched off for this file, so the one accepted
// upload (a 1x1 PNG, deleted again) and any regression that lets a refused
// file through land in the local ./media folder, never in a Blob store.

let payload: Payload

beforeAll(async () => {
  delete process.env.BLOB_READ_WRITE_TOKEN
  const { default: config } = await import('@/payload.config')
  payload = await getPayload({ config: await config })
})

function upload(name: string, mimetype: string, content: string) {
  const data = Buffer.from(content)
  return payload.create({
    collection: 'media',
    data: { alt: 'test' },
    file: { data, mimetype, name, size: data.length },
  })
}

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>'

describe('media upload type allowlist', () => {
  it('refuses SVG', async () => {
    await expect(upload('logo.svg', 'image/svg+xml', svg)).rejects.toMatchObject({
      name: 'ValidationError',
    })
    await expect(
      upload('logo.svg', 'image/svg+xml', `<?xml version="1.0"?>${svg}`),
    ).rejects.toMatchObject({ name: 'ValidationError' })
  })

  it('refuses HTML and XML', async () => {
    await expect(
      upload('page.html', 'text/html', '<html><script>alert(1)</script></html>'),
    ).rejects.toMatchObject({ name: 'ValidationError' })
    await expect(upload('data.xml', 'application/xml', '<?xml version="1.0"?><a/>')).rejects.toMatchObject({
      name: 'ValidationError',
    })
  })

  it('refuses a PDF even though it is detectable', async () => {
    await expect(
      upload('doc.pdf', 'application/pdf', '%PDF-1.4\n%%EOF'),
    ).rejects.toMatchObject({ name: 'ValidationError' })
  })

  it('accepts a PNG', async () => {
    // 1x1 transparent PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    )
    const doc = await payload.create({
      collection: 'media',
      data: { alt: 'test pixel' },
      file: { data: png, mimetype: 'image/png', name: `media-upload-spec-${Date.now()}.png`, size: png.length },
      context: { skipProductImageAutoLink: true },
    })
    expect(doc.mimeType).toBe('image/png')
    await payload.delete({ collection: 'media', id: doc.id })
  })

  it('has the media collection configured with the raster allowlist and a size limit', () => {
    const media = payload.collections.media.config
    expect((media.upload as { mimeTypes?: string[] }).mimeTypes).toEqual([
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/avif',
      'image/gif',
    ])
    const upload = payload.config.upload as { limits?: { fileSize?: number }; abortOnLimit?: boolean }
    expect(upload.limits?.fileSize).toBe(10 * 1024 * 1024)
    expect(upload.abortOnLimit).toBe(true)
  })
})
