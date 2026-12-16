import { ValidationError } from 'payload'

/**
 * Admin password policy (audit AUTHZ-3). Payload's built-in password field
 * accepts 3 characters and cannot be redefined, so the minimum is enforced in
 * a `beforeOperation` hook on the users collection. That hook sees the
 * plain-text password for every operation that sets one: create (including
 * /admin/create-first-user), update / updateByID (password change) and
 * resetPassword. `beforeValidate` would not do: resetPassword hands it the
 * stored user (salt/hash), not the new password.
 *
 * Login is deliberately not checked, so an account that predates the policy
 * can still sign in and then change its password.
 */
export const MIN_ADMIN_PASSWORD_LENGTH = 12

const PASSWORD_SETTING_OPERATIONS = new Set(['create', 'update', 'updateByID', 'resetPassword'])

/** Returns an error message, or null when the password is acceptable. */
export function checkAdminPassword(password: unknown): string | null {
  if (typeof password !== 'string') return 'Password is required.'
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`
  }
  return null
}

type BeforeOperationArgs = {
  args: unknown
  collection?: { slug?: string }
  operation: string
}

/**
 * Users `beforeOperation` hook. Typed structurally on purpose: the hook's
 * argument type differs between Payload minors (3.86 / 3.97), the fields read
 * here do not. Returns nothing, so Payload keeps the operation args unchanged.
 */
export function enforceAdminPasswordPolicy({ args, collection, operation }: BeforeOperationArgs): void {
  if (!PASSWORD_SETTING_OPERATIONS.has(operation)) return
  const data = (args as { data?: { password?: unknown } } | undefined)?.data
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'password')) return
  // An update that carries an empty password field changes nothing (the admin
  // UI omits it); only a real attempt to set a password is checked.
  const empty = data.password === undefined || data.password === null || data.password === ''
  if (empty && operation !== 'create' && operation !== 'resetPassword') return
  const problem = checkAdminPassword(data.password)
  if (problem) {
    throw new ValidationError({
      collection: collection?.slug ?? 'users',
      errors: [{ message: problem, path: 'password' }],
    })
  }
}
