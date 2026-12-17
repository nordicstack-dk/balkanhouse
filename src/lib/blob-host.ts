/**
 * Vercel Blob host allowed for product images (audit INPUT-5).
 *
 * The wildcard `*.public.blob.vercel-storage.com` matches every Vercel
 * customer's public store, which turns `/_next/image` into an image proxy for
 * anyone's files, billed to the shop. Set BLOB_PUBLIC_HOST to the shop's own
 * store host (the host part of any product image URL, e.g.
 * `abcd1234.public.blob.vercel-storage.com`) to allow only that store, in both
 * the image optimiser and the CSP. Unset or malformed falls back to the
 * wildcard, so images keep working until the variable is set.
 */
export const BLOB_WILDCARD_HOST = '*.public.blob.vercel-storage.com'

const STORE_HOST = /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/

export function blobPublicHost(raw: string | undefined): string {
  const host = raw?.trim().toLowerCase()
  if (!host) return BLOB_WILDCARD_HOST
  if (STORE_HOST.test(host)) return host
  console.warn(
    '[config] BLOB_PUBLIC_HOST is not a <store>.public.blob.vercel-storage.com host; allowing all Blob stores.',
  )
  return BLOB_WILDCARD_HOST
}
