import type { CollectionConfig } from 'payload'

import { authenticated, nobody } from '@/access'

/**
 * Processed payment-gateway webhook events, one row per Frisbii webhook.
 *
 * Rows are keyed by the signed webhook `id` (the value covered by the HMAC
 * signature), stored in the `eventId` column. Rows written before that change
 * are keyed by the unsigned `event_id` instead; both live in the same column.
 *
 * Frisbii delivers webhooks at least once and retries a failing one for three
 * days, and recommends storing the id of every processed webhook (audit item 7).
 * The webhook route answers 200 without reprocessing when the id is already
 * here. The row is written only after an event was processed successfully, so a
 * failed attempt is still retried. The unique index makes two racing deliveries
 * converge on one row.
 *
 * Written only by the server (local API). Admins can read it for support.
 */
export const PaymentEvents: CollectionConfig = {
  slug: 'payment-events',
  labels: {
    singular: 'Payment event',
    plural: 'Payment events',
  },
  admin: {
    useAsTitle: 'eventId',
    group: 'System',
    defaultColumns: ['eventId', 'eventType', 'order', 'outcome', 'createdAt'],
    description: 'Processed Frisbii webhook events (deduplication log). Read-only.',
  },
  access: {
    read: authenticated,
    create: nobody,
    update: nobody,
    delete: nobody,
  },
  fields: [
    {
      name: 'eventId',
      type: 'text',
      required: true,
      unique: true,
      index: true,
    },
    {
      name: 'eventType',
      type: 'text',
    },
    {
      name: 'order',
      type: 'relationship',
      relationTo: 'orders',
    },
    {
      name: 'outcome',
      type: 'text',
      admin: {
        description: 'What the webhook did: applied, or the reason it changed nothing.',
      },
    },
  ],
}
