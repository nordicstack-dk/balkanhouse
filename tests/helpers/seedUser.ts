import { randomBytes } from 'node:crypto'

import { getPayload } from 'payload'
import config from '../../src/payload.config.js'

/**
 * Throwaway admin for the e2e admin tests. A random password per run (audit
 * item 18): a crashed run that leaves the user behind does not leave a known
 * login. Only ever created in the test database (see tests/helpers/test-env.ts).
 */
export const testUser = {
  email: 'e2e-admin@example.invalid',
  password: randomBytes(24).toString('base64url'),
}

/**
 * Seeds a test user for e2e admin tests.
 */
export async function seedTestUser(): Promise<void> {
  const payload = await getPayload({ config })

  // Delete existing test user if any
  await payload.delete({
    collection: 'users',
    where: {
      email: {
        equals: testUser.email,
      },
    },
  })

  // Create fresh test user
  await payload.create({
    collection: 'users',
    data: testUser,
  })
}

/**
 * Cleans up test user after tests
 */
export async function cleanupTestUser(): Promise<void> {
  const payload = await getPayload({ config })

  await payload.delete({
    collection: 'users',
    where: {
      email: {
        equals: testUser.email,
      },
    },
  })
}
