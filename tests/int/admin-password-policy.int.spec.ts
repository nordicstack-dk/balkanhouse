import { describe, expect, it, vi } from 'vitest'

import {
  MIN_ADMIN_PASSWORD_LENGTH,
  checkAdminPassword,
  enforceAdminPasswordPolicy,
} from '@/access/password-policy'

vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
const { Users } = await import('@/collections/Users')

// Admin password policy and lockout (audit AUTHZ-3).

const short = 'a'.repeat(MIN_ADMIN_PASSWORD_LENGTH - 1)
const ok = 'a'.repeat(MIN_ADMIN_PASSWORD_LENGTH)

function run(operation: string, data: Record<string, unknown> | undefined) {
  return () => enforceAdminPasswordPolicy({ args: { data }, collection: { slug: 'users' }, operation })
}

/** The field-level message of the ValidationError, or null when nothing threw. */
function failure(fn: () => void): string | null {
  try {
    fn()
    return null
  } catch (error) {
    const errors = (error as { data?: { errors?: { message: string }[] } }).data?.errors
    return errors?.[0]?.message ?? String(error)
  }
}

describe('checkAdminPassword', () => {
  it('requires at least 12 characters', () => {
    expect(MIN_ADMIN_PASSWORD_LENGTH).toBe(12)
    expect(checkAdminPassword('abc')).toMatch(/at least 12/)
    expect(checkAdminPassword(short)).toMatch(/at least 12/)
    expect(checkAdminPassword(ok)).toBeNull()
    expect(checkAdminPassword(undefined)).toMatch(/required/)
  })
})

describe('enforceAdminPasswordPolicy (users beforeOperation hook)', () => {
  it('rejects a short password on create, update and reset', () => {
    for (const op of ['create', 'update', 'updateByID', 'resetPassword']) {
      expect(failure(run(op, { email: 'a@example.invalid', password: short })), op).toMatch(
        /at least 12/,
      )
    }
  })

  it('throws a Payload ValidationError on the password field', () => {
    try {
      run('create', { password: 'abc' })()
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ name: 'ValidationError', status: 400 })
      expect((error as { data?: { errors?: { path: string }[] } }).data?.errors?.[0]?.path).toBe(
        'password',
      )
    }
  })

  it('accepts a long enough password', () => {
    for (const op of ['create', 'update', 'resetPassword']) {
      expect(run(op, { password: ok }), op).not.toThrow()
    }
  })

  it('ignores updates that do not set a password', () => {
    expect(run('update', { email: 'new@example.invalid' })).not.toThrow()
    expect(run('update', { password: '' })).not.toThrow()
    expect(run('update', undefined)).not.toThrow()
  })

  it('never checks login, so an account predating the policy can still sign in', () => {
    expect(run('login', { email: 'a@example.invalid', password: 'abc' })).not.toThrow()
  })
})

describe('Users auth config', () => {
  it('registers the policy hook', () => {
    expect(Users.hooks?.beforeOperation).toContain(enforceAdminPasswordPolicy)
  })

  it('sets lockout explicitly (10 attempts, 5 minutes)', () => {
    const auth = Users.auth as { maxLoginAttempts?: number; lockTime?: number }
    expect(auth.maxLoginAttempts).toBe(10)
    expect(auth.lockTime).toBe(5 * 60 * 1000)
  })
})
