import { config as loadEnv } from 'dotenv'

/**
 * Test environment guard (audit items 18 and 41). Tests never use the
 * DATABASE_URL in `.env`: that is production, and the helpers create and
 * delete an admin user.
 *
 * Two modes:
 * - Unit (`applyUnitTestEnv`, Vitest unit config, CI): no database at all.
 *   DATABASE_URL points at an unreachable placeholder and push is off, so the
 *   unit specs (mocked Payload) run anywhere, and anything that would boot real
 *   Payload fails to connect instead of reaching a real database.
 * - Database (`applyTestDatabaseEnv`, Vitest DB config, Playwright): requires
 *   TEST_DATABASE_URL (test.env.local, git-ignored, or the environment), which
 *   must be a real URL naming a different database than `.env`. Push stays off
 *   unless TEST_DATABASE_PUSH=true, which pushes to the TEST database only.
 *
 * Both throw (refusing to run) when their conditions are not met.
 */
export const NO_DATABASE = 'postgres://no-test-database@127.0.0.1:1/none'

function dbIdentity(url: string): string | null {
  try {
    const parsed = new URL(url)
    return `${parsed.hostname.replace(/-pooler(?=\.)/, '')}/${parsed.pathname.replace(/^\//, '')}`
  } catch {
    return null
  }
}

/** Unit specs: no database, whatever .env or the shell says. */
export function applyUnitTestEnv(): void {
  process.env.DATABASE_URL = NO_DATABASE
  process.env.PAYLOAD_DISABLE_DB_PUSH = 'true'
  // Mocked-Payload specs need no secret, but config evaluation must not fail.
  process.env.PAYLOAD_SECRET ||= 'unit-tests-only-not-a-secret'
}

export function applyTestDatabaseEnv(options: { loadFiles?: boolean } = {}): void {
  const loadFiles = options.loadFiles ?? true
  // .env first (to learn the real DATABASE_URL), then the test files on top.
  if (loadFiles) loadEnv({ path: '.env' })
  const realDatabaseUrl = process.env.DATABASE_URL ?? ''
  if (loadFiles) {
    loadEnv({ path: 'test.env', override: true })
    loadEnv({ path: 'test.env.local', override: true })
  }

  const testUrl = process.env.TEST_DATABASE_URL?.trim()
  if (!testUrl || testUrl === 'none') {
    throw new Error(
      'Refusing to run database-backed tests: TEST_DATABASE_URL is not set. Put a dedicated ' +
        'test database (Neon branch or local Docker) in test.env.local. Tests never use ' +
        'DATABASE_URL from .env. Unit specs need no database: pnpm test:int.',
    )
  }

  const testId = dbIdentity(testUrl)
  if (!testId) throw new Error('Refusing to run tests: TEST_DATABASE_URL is not a valid URL.')
  if (testUrl === realDatabaseUrl || (realDatabaseUrl && testId === dbIdentity(realDatabaseUrl))) {
    throw new Error(
      'Refusing to run tests: TEST_DATABASE_URL points at the same database as DATABASE_URL in .env.',
    )
  }
  process.env.DATABASE_URL = testUrl
  process.env.PAYLOAD_DISABLE_DB_PUSH = process.env.TEST_DATABASE_PUSH === 'true' ? 'false' : 'true'
}
