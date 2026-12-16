import type { PayloadRequest } from 'payload'

/**
 * Access helpers (audit AUTHZ-5). Every collection and global states its
 * access explicitly instead of relying on Payload's implicit default, so a
 * missing `access` key can no longer be mistaken for "public" (or the reverse)
 * and the tests/db access matrix pins the intended rules.
 *
 * `authenticated` is exactly Payload's built-in default
 * (`({ req: { user } }) => Boolean(user)`), so switching to it changes nothing
 * at runtime. Role checks (admin vs. staff, shortlist item 40) belong here too
 * once roles exist.
 *
 * Remember that the local API (payload.find etc.) skips access control unless
 * the caller passes `overrideAccess: false`; these rules guard REST and the
 * admin UI.
 */
type AccessArgs = { req: PayloadRequest }

/** Any signed-in admin user. */
export const authenticated = ({ req }: AccessArgs): boolean => Boolean(req.user)

/** Everyone, including anonymous visitors. Use only for genuinely public data. */
export const anyone = (): boolean => true

/** Nobody through the API; server code writes with the local API (overrideAccess). */
export const nobody = (): boolean => false

/** read/create/update/delete for signed-in admins only. */
export const authenticatedOnly = {
  read: authenticated,
  create: authenticated,
  update: authenticated,
  delete: authenticated,
}
