import { describe, expect, it, vi } from 'vitest'
import { BLOB_WILDCARD_HOST, blobPublicHost } from '@/lib/blob-host'

describe('blobPublicHost (INPUT-5)', () => {
  it('uses the configured store host', () => {
    expect(blobPublicHost('Abcd1234.public.blob.vercel-storage.com ')).toBe(
      'abcd1234.public.blob.vercel-storage.com',
    )
  })

  it('falls back to the wildcard when unset', () => {
    expect(blobPublicHost(undefined)).toBe(BLOB_WILDCARD_HOST)
    expect(blobPublicHost('  ')).toBe(BLOB_WILDCARD_HOST)
  })

  it('refuses hosts outside Vercel Blob and wildcards', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const bad of [
      'evil.example',
      '*.public.blob.vercel-storage.com',
      'https://abcd.public.blob.vercel-storage.com',
      'abcd.public.blob.vercel-storage.com.evil.example',
      'abcd.private.blob.vercel-storage.com',
    ]) {
      expect(blobPublicHost(bad)).toBe(BLOB_WILDCARD_HOST)
    }
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
