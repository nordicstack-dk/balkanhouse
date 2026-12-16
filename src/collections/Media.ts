import type { CollectionConfig } from 'payload'

import { anyone, authenticated } from '@/access'

import { autoLinkMediaToMatchingProduct } from '@/lib/product-image-link'
import { revalidateStorefrontTags } from '@/lib/revalidate-storefront'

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
  upload: true,
}
