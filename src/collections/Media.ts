import type { CollectionConfig } from 'payload'

import { anyone, authenticated } from '@/access'

import { autoLinkMediaToMatchingProduct } from '@/lib/product-image-link'
import { revalidateStorefrontTags } from '@/lib/revalidate-storefront'

/**
 * Raster images only (audit SUPPLY-5 / INPUT-4). SVG is excluded on purpose:
 * it is a script-capable document (stored XSS / phishing host when served
 * inline), and nothing in the shop relies on SVG uploads. Payload sniffs the
 * file content where the type is detectable and otherwise falls back to the
 * file extension, so .svg / .html / .xml uploads are refused.
 */
export const MEDIA_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']

export const Media: CollectionConfig = {
  slug: 'media',
  labels: {
    singular: 'Media file',
    plural: 'Media',
  },
  access: {
    // Public read is a deliberate owner decision (audit AUTHZ-6): product
    // images are catalogue data and older rows may still use /api/media/file
    // URLs that the image optimizer fetches anonymously.
    read: anyone,
    create: authenticated,
    update: authenticated,
    delete: authenticated,
  },
  admin: {
    useAsTitle: 'filename',
    defaultColumns: ['filename', 'alt', 'updatedAt'],
    listSearchableFields: ['filename', 'alt'],
    group: 'Catalog',
    description: 'Images used across the shop. Product photos can be uploaded here or directly from a product.',
  },
  hooks: {
    afterChange: [
      () => revalidateStorefrontTags('products', 'promotions'),
      async ({ doc, req, context }) => {
        if (context?.skipProductImageAutoLink) return
        try {
          await autoLinkMediaToMatchingProduct(req.payload, doc, { req })
        } catch (error) {
          console.error('[media] Product image auto-link failed:', error)
        }
      },
    ],
    afterDelete: [() => revalidateStorefrontTags('products', 'promotions')],
  },
  fields: [
    {
      name: 'alt',
      type: 'text',
      required: true,
      admin: {
        description: 'Describes the image for screen readers and SEO. Required.',
      },
    },
  ],
  upload: {
    mimeTypes: MEDIA_MIME_TYPES,
  },
}
