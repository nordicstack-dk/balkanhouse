import type { CollectionConfig } from 'payload'

import { nobody } from '@/access'

/**
 * The rotating secrets that make visitor hashes irreversible.
 *
 * One row per UTC day holding a random 32-byte salt. The purge deletes
 * rows older than two days, and *that deletion is the privacy guarantee*: once
 * a day's salt is gone, the hashes recorded that day can no longer be
 * recomputed from an IP address by anyone, including an attacker holding a dump
 * of this database.
 *
 * Treat these rows as secrets. The collection is hidden from the admin nav and
 * closed to the API entirely — even a signed-in admin has no reason to read a
 * salt, and not exposing it keeps the guarantee true.
 */
export const AnalyticsSalts: CollectionConfig = {
  slug: 'analytics-salts',
  labels: {
    singular: 'Analytics salt',
    plural: 'Analytics salts',
  },
  admin: {
    useAsTitle: 'day',
    group: 'System',
    hidden: true,
    description: 'Daily rotating salts for visitor hashing. Secret — not readable via the API.',
  },
  access: {
    read: nobody,
    create: nobody,
    update: nobody,
    delete: nobody,
  },
  fields: [
    {
      name: 'day',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        description:
          'UTC date (YYYY-MM-DD). Unique, so racing serverless instances converge on one salt per day.',
      },
    },
    {
      name: 'salt',
      type: 'text',
      required: true,
    },
  ],
}
