import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Throwaway admin for the e2e admin tests. A random password per run (audit
 * item 18): a crashed run that leaves the user behind does not leave a known
 * login. Only ever created in the test database (see tests/helpers/test-env.ts).
 */
export const testUser = {
  email: 'e2e-admin@example.invalid',
  password: randomBytes(24).toString('base64url'),
}

const runner = path.join(path.dirname(fileURLToPath(import.meta.url)), 'seed-user.run.ts')

/**
 * Payload is booted in a separate `tsx` process. Inside Playwright's test
 * loader, the config's `next/cache` import does not resolve under native ESM,
 * so importing the Payload config here fails before any test runs. The child
 * inherits DATABASE_URL, which playwright.config.ts already switched to the
 * test database; the password travels in the environment, not in argv.
 */
function run(action: 'seed' | 'cleanup'): void {
  const { NODE_OPTIONS: _drop, ...env } = process.env
  execFileSync(process.execPath, ['--import', 'tsx/esm', runner, action], {
    env: {
      ...env,
      NODE_OPTIONS: '--no-deprecation',
      E2E_USER_EMAIL: testUser.email,
      E2E_USER_PASSWORD: testUser.password,
    },
    stdio: 'inherit',
  })
}

/** Seeds a test user for e2e admin tests. */
export async function seedTestUser(): Promise<void> {
  run('seed')
}

/** Cleans up test user after tests. */
export async function cleanupTestUser(): Promise<void> {
  run('cleanup')
}
