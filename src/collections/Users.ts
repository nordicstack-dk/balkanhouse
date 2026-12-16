import type { CollectionConfig } from 'payload'

import { authenticated } from '@/access'

export const Users: CollectionConfig = {
  slug: 'users',
  labels: {
    singular: 'Admin user',
    plural: 'Admin users',
  },
  // Explicit (audit AUTHZ-5); identical to Payload's default: signed-in only.
  // There is no self-registration: creating a user needs a signed-in admin
  // (or the empty-database first-register flow).
  access: {
    read: authenticated,
    create: authenticated,
    update: authenticated,
    delete: authenticated,
    unlock: authenticated,
    admin: authenticated,
  },
  admin: {
    useAsTitle: 'email',
    group: 'System',
    description: 'Accounts that can sign in to this admin panel.',
  },
  auth: {
    // Default is 2h; extend so an idle admin tab doesn't expire mid-work and
    // start returning 401/403 on every background request. The admin UI also
    // refreshes the token while active, so this mainly covers idle gaps.
    tokenExpiration: 60 * 60 * 8, // 8 hours
    cookies: {
      // Payload defaults to secure: false; the session cookie must never travel
      // over plain http in production (audit item 15). Local http dev keeps working.
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'Lax',
    },
  },
  fields: [
    // Email added by default
    // Add more fields as needed
  ],
  versions: false,
}
