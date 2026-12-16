import { config as loadEnv } from 'dotenv'

/**
 * Point every test run at a dedicated test database, never the one in `.env`
 * (audit item 18). `.env` holds the production DATABASE_URL, and the test
 * helpers create and delete an admin user.
 *
 * - TEST_DATABASE_URL (in test.env.local, git-ignored, or the environment)
 *   must be set and must not name the same host and database as DATABASE_URL.
 * - TEST_DATABASE_URL=none runs with no database at all (pure unit tests);
 *   anything that boots Payload then fails to connect instead of reaching
 *   a real database.
 * - Schema push is disabled unless TEST_DATABASE_PUSH=true, which pushes to
 *   the TEST database only.
 *
 * Throws (refusing to run) when the conditions are not met.
 */
const NO_DATABASE = 'postgres://no-test-database@127.0.0.1:1/none'

function dbIdentity(url: string): string | null {
  try {
    const parsed = new URL(url)
    return `${parsed.hostname.replace(/-pooler(?=\.)/, '')}/${parsed.pathname.replace(/^\//, '')}`
  } catch {
    return null
  }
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
  if (!testUrl) {
    throw new Error(
      'Refusing to run tests: TEST_DATABASE_URL is not set. Put a dedicated test database ' +
        '(Neon branch or local Docker) in test.env.local, or set TEST_DATABASE_URL=none for ' +
        'tests that need no database. Tests never use DATABASE_URL from .env.',
    )
  }

  if (testUrl === 'none') {
    process.env.DATABASE_URL = NO_DATABASE
  } else {
    const testId = dbIdentity(testUrl)
    if (!testId) throw new Error('Refusing to run tests: TEST_DATABASE_URL is not a valid URL.')
    if (testUrl === realDatabaseUrl || (realDatabaseUrl && testId === dbIdentity(realDatabaseUrl))) {
      throw new Error(
        'Refusing to run tests: TEST_DATABASE_URL points at the same database as DATABASE_URL in .env.',
      )
    }
    process.env.DATABASE_URL = testUrl
  }

  process.env.PAYLOAD_DISABLE_DB_PUSH = process.env.TEST_DATABASE_PUSH === 'true' ? 'false' : 'true'
}
