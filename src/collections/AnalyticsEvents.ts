import type { CollectionConfig } from 'payload'

import {
  ANALYTICS_EVENT_OPTIONS,
  DEVICE_TYPE_OPTIONS,
  PAGE_TYPE_OPTIONS,
} from '@/lib/analytics/contracts'
import { authenticated, nobody } from '@/access'

/**
 * One row per tracked interaction on the storefront.
 *
 * Read the field list as the answer to "what do we actually keep about a
 * visitor", because that list *is* the privacy policy in executable form:
 *
 *   kept     — a daily-rotating pseudonymous hash, the page path, the language,
 *              a coarse device class, a two-letter country, the referring host,
 *              and how long the page was visible.
 *   dropped  — the IP address, the User-Agent string, the query string, the
 *              full referrer URL, and any link to a customer or an order.
 *
 * Nothing here identifies a person, and the hash cannot be traced back to one
 * after the day's salt is deleted (see lib/analytics/visitor-hash.ts). Rows are
 * deleted wholesale after the retention window by the purge (lib/analytics/purge.ts),
 * which runs automatically on salt rotation and on demand from the dashboard.
 *
 * Written exclusively server-side through the local API with overrideAccess;
 * the collection is hidden and read-only in the admin because the dashboard at
 * /admin/statistics is the intended way to look at it.
 */
export const AnalyticsEvents: CollectionConfig = {
  slug: 'analytics-events',
  labels: {
    singular: 'Analytics event',
    plural: 'Analytics events',
  },
  admin: {
    useAsTitle: 'path',
    group: 'System',
    hidden: true,
    defaultColumns: ['type', 'path', 'occurredAt', 'deviceType', 'country'],
    description: 'Cookieless, pseudonymous traffic events behind the statistics dashboard.',
  },
  access: {
    // Signed-in admins may read; nobody writes through the API. The collect
    // endpoint and the purge use the local API with overrideAccess, so
    // closing these off costs nothing and removes the write surface entirely.
    read: authenticated,
    create: nobody,
    update: nobody,
    delete: nobody,
  },
  timestamps: true,
  fields: [
    {
      name: 'type',
      type: 'select',
      required: true,
      index: true,
      options: ANALYTICS_EVENT_OPTIONS,
    },
    {
      name: 'occurredAt',
      type: 'date',
      required: true,
      index: true,
      admin: {
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Server receipt time. Every dashboard query ranges on this.',
      },
    },
    {
      name: 'visitorHash',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description:
          'sha256(daily salt + IP + user agent + site). The salt rotates every 24h and old salts are deleted, so this cannot be reversed or linked across days.',
      },
    },
    {
      name: 'viewId',
      type: 'text',
      index: true,
      admin: {
        description:
          'Random per-pageview id, held in browser memory only (never stored on the device). Lets the exit beacon attach a duration to the right row.',
      },
    },
    {
      name: 'path',
      type: 'text',
      required: true,
      index: true,
      admin: {
        description: 'Locale-stripped path. Query strings are discarded before storage.',
      },
    },
    {
      name: 'pageType',
      type: 'select',
      required: true,
      index: true,
      options: PAGE_TYPE_OPTIONS,
    },
    {
      name: 'locale',
      type: 'text',
      index: true,
      admin: { description: 'Storefront language the page was viewed in (ro/da/en).' },
    },
    {
      name: 'product',
      type: 'relationship',
      relationTo: 'products',
      index: true,
      admin: {
        description:
          'Set on product views and add-to-cart events, so "hot products" can join to the catalogue.',
      },
    },
    {
      name: 'durationMs',
      type: 'number',
      admin: {
        description:
          'Visible time on the page, sent by the exit beacon. Null when the visitor left before it fired.',
      },
    },
    {
      name: 'referrerHost',
      type: 'text',
      index: true,
      admin: { description: 'Host of the referring site only — never the full URL.' },
    },
    {
      name: 'country',
      type: 'text',
      index: true,
      admin: { description: 'Two-letter country from edge geolocation. No city or region.' },
    },
    {
      name: 'deviceType',
      type: 'select',
      options: DEVICE_TYPE_OPTIONS,
      index: true,
      admin: { description: 'Derived from the user agent; the agent string itself is discarded.' },
    },
  ],
}
