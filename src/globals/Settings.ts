import type { GlobalConfig } from 'payload'

import { hasAtMostTwoDecimals } from '@/lib/pricing'
import {
  CATALOG_CACHE_TAGS,
  isCatalogCacheEnabled,
  revalidateStorefrontTags,
} from '@/lib/revalidate-storefront'
import { authenticated } from '@/access'

export const Settings: GlobalConfig = {
  slug: 'settings',
  label: 'Site Settings',
  access: {
    read: authenticated,
    update: authenticated,
  },
  admin: {
    group: 'Settings',
    description:
      'Site-wide contact and business details. Business fields left empty are simply not shown; fill them in before relying on them.',
  },
  hooks: {
    afterChange: [
      ({ doc, previousDoc }) => {
        // Flipping the catalogue-cache switch also drops the catalogue caches:
        // entries written before it was turned off are long past their TTL, and
        // an expired-by-time entry is served once more before it is refreshed.
        const flipped = isCatalogCacheEnabled(doc) !== isCatalogCacheEnabled(previousDoc)
        revalidateStorefrontTags('pages', ...(flipped ? CATALOG_CACHE_TAGS : []))
      },
    ],
  },
  fields: [
    {
      name: 'email',
      type: 'text',
      defaultValue: 'info@balkanhouse.dk',
      admin: {
        description: 'Public support email address (shared across all languages). Also the reply-to address of order emails.',
      },
    },
    {
      name: 'phone',
      type: 'text',
      defaultValue: '+45 00 00 00 00',
      admin: {
        description: 'Public support phone number (shared across all languages).',
      },
    },
    {
      type: 'collapsible',
      label: 'Business details',
      admin: {
        description:
          'Shown in the footer, on the contact page and in order emails only when filled in (audit item 26). Leave empty until you have the real values.',
      },
      fields: [
        { name: 'legalName', type: 'text', label: 'Legal name' },
        { name: 'addressLine', type: 'text', label: 'Street address' },
        {
          type: 'row',
          fields: [
            { name: 'postalCode', type: 'text', label: 'Postal code' },
            { name: 'city', type: 'text', label: 'City' },
          ],
        },
        {
          name: 'cvr',
          type: 'text',
          label: 'CVR number',
          validate: (value: unknown) =>
            value == null || value === '' || /^\d{8}$/.test(String(value).replace(/\s/g, ''))
              ? true
              : 'A CVR number has 8 digits.',
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Delivery and pickup',
      admin: {
        description:
          'Shown at checkout and in order emails only when filled in (audit item 28).',
      },
      fields: [
        {
          name: 'deliveryPriceDkk',
          type: 'number',
          label: 'Home delivery price (DKK)',
          min: 0,
          validate: (value: unknown) =>
            value == null || (typeof value === 'number' && hasAtMostTwoDecimals(value))
              ? true
              : 'Use at most 2 decimals.',
          admin: {
            step: 0.01,
            description:
              'Flat price added to home-delivery orders and shown at checkout. Leave empty to keep delivery at 0 kr (cost communicated at confirmation). Pickup is always free.',
          },
        },
        {
          name: 'freeDeliveryAboveDkk',
          type: 'number',
          label: 'Free home delivery from (DKK)',
          min: 0,
          validate: (value: unknown) =>
            value == null || (typeof value === 'number' && hasAtMostTwoDecimals(value))
              ? true
              : 'Use at most 2 decimals.',
          admin: {
            step: 0.01,
            description:
              'Optional. When the products subtotal reaches this amount, home delivery is free. Only used together with a delivery price above; leave empty for no free-delivery threshold.',
          },
        },
        {
          name: 'pickupAddress',
          type: 'textarea',
          label: 'Pickup address',
          admin: { description: 'Where customers collect pickup orders.' },
        },
        {
          name: 'pickupHours',
          type: 'textarea',
          label: 'Pickup opening hours',
          admin: { description: 'For example: Mon–Fri 10–18, Sat 10–14.' },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Privacy',
      fields: [
        {
          name: 'customerDataRetentionMonths',
          type: 'number',
          label: 'Keep customer personal data for (months)',
          min: 1,
          validate: (value: unknown) =>
            value == null || (typeof value === 'number' && Number.isInteger(value) && value > 0)
              ? true
              : 'Use a whole number of months, or leave empty.',
          admin: {
            step: 1,
            description:
              'Optional. When filled in, the daily cron blanks names, email, phone and address on customers and their orders once their LAST order is older than this many months. Orders themselves are never deleted (bookkeeping). Leave empty to keep everything (nothing is anonymised).',
          },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Storefront caching',
      fields: [
        {
          name: 'catalogCacheEnabled',
          type: 'checkbox',
          label: 'Cache products, categories and promotions',
          defaultValue: true,
          admin: {
            description:
              'On: the shop keeps products, categories and promotions in a cache for up to 5 minutes, so pages load without asking the database. Saving in this admin panel clears the cache at once; a change made directly in the database can take 5 minutes and one extra page reload to show, unless you press "Refresh storefront now" below. Off: every page load reads the database, so the shop always shows current data, but pages are slower and the database works harder. Takes effect on the next page load after saving.',
          },
        },
        {
          name: 'refreshStorefrontAction',
          type: 'ui',
          admin: {
            components: {
              Field: '@/components/admin/RefreshStorefrontButton#RefreshStorefrontButton',
            },
          },
        },
      ],
    },
  ],
}
