import type { CollectionConfig } from 'payload'

import { authenticated } from '@/access'
import { enforceAdminPasswordPolicy } from '@/access/password-policy'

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
  hooks: {
    // Minimum password length on create, change and reset (audit AUTHZ-3).
    beforeOperation: [enforceAdminPasswordPolicy],
  },
  auth: {
    // Default is 2h; extend so an idle admin tab doesn't expire mid-work and
    // start returning 401/403 on every background request. The admin UI also
    // refreshes the token while active, so this mainly covers idle gaps.
    tokenExpiration: 60 * 60 * 8, // 8 hours
    // Lockout (audit AUTHZ-3), explicit instead of Payload's 5 / 10 min.
    // Trade-off: the lockout is per account, so anyone who knows the admin
    // email can keep the owner locked out by repeating bad logins; a lower
    // lockTime and a higher attempt count make that cost the owner less, while
    // 10 guesses per 5 minutes (~2,900/day) is still useless against a
    // 12+ character password. Per-IP throttling is not done here: it needs a
    // WAF rate-limit rule on POST /api/users/login, /forgot-password and
    // /reset-password (owner action).
    maxLoginAttempts: 10,
    lockTime: 5 * 60 * 1000, // 5 minutes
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
