import { describe, it, expect } from 'vitest'

import { applyTestDatabaseEnv, applyUnitTestEnv, NO_DATABASE } from '../helpers/test-env'

// Guards the guard (audit item 18). Each case sets env vars, runs the guard and
// restores them. Env files are not read here, so a local test.env.local
// cannot change the outcome.
function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {}
  for (const key of ['DATABASE_URL', 'TEST_DATABASE_URL', 'TEST_DATABASE_PUSH', 'PAYLOAD_DISABLE_DB_PUSH', 'REAL_DATABASE_URL_BEFORE_TESTS', ...Object.keys(vars)]) {
    saved[key] = process.env[key]
  }
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fn()
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const PROD = 'postgresql://u:p@ep-prod-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=verify-full'

describe('applyTestDatabaseEnv', () => {
  it('refuses to run without TEST_DATABASE_URL', () => {
    withEnv({ DATABASE_URL: PROD, TEST_DATABASE_URL: '' }, () => {
      expect(() => applyTestDatabaseEnv({ loadFiles: false })).toThrow('TEST_DATABASE_URL is not set')
    })
  })

  it('refuses a test URL that names the production database (pooler or not)', () => {
    withEnv(
      {
        DATABASE_URL: PROD,
        TEST_DATABASE_URL: 'postgresql://other:pw@ep-prod-123.eu-central-1.aws.neon.tech/neondb',
      },
      () => expect(() => applyTestDatabaseEnv({ loadFiles: false })).toThrow('same database'),
    )
  })

  it('switches DATABASE_URL to the test database and disables push', () => {
    withEnv(
      { DATABASE_URL: PROD, TEST_DATABASE_URL: 'postgresql://t:t@localhost:5432/bh_test' },
      () => {
        applyTestDatabaseEnv({ loadFiles: false })
        expect(process.env.DATABASE_URL).toBe('postgresql://t:t@localhost:5432/bh_test')
        expect(process.env.PAYLOAD_DISABLE_DB_PUSH).toBe('true')
      },
    )
  })

  it('accepts a second evaluation in a worker that inherited the switched DATABASE_URL', () => {
    const TEST = 'postgresql://t:t@localhost:5432/bh_test'
    withEnv({ DATABASE_URL: PROD, TEST_DATABASE_URL: TEST, REAL_DATABASE_URL_BEFORE_TESTS: undefined }, () => {
      applyTestDatabaseEnv({ loadFiles: false })
      // A Playwright worker starts with DATABASE_URL = TEST and evaluates the config again.
      applyTestDatabaseEnv({ loadFiles: false })
      expect(process.env.DATABASE_URL).toBe(TEST)
    })
  })

  it('still refuses production on a second evaluation', () => {
    withEnv(
      {
        DATABASE_URL: 'postgresql://t:t@localhost:5432/bh_test',
        REAL_DATABASE_URL_BEFORE_TESTS: PROD,
        TEST_DATABASE_URL: PROD,
      },
      () => expect(() => applyTestDatabaseEnv({ loadFiles: false })).toThrow('same database'),
    )
  })

  it('refuses TEST_DATABASE_URL=none for database-backed runs', () => {
    withEnv({ DATABASE_URL: PROD, TEST_DATABASE_URL: 'none' }, () => {
      expect(() => applyTestDatabaseEnv({ loadFiles: false })).toThrow('TEST_DATABASE_URL is not set')
    })
  })

  it('unit mode needs no test database and never keeps the real DATABASE_URL', () => {
    withEnv({ DATABASE_URL: PROD, TEST_DATABASE_URL: undefined, PAYLOAD_DISABLE_DB_PUSH: 'false' }, () => {
      applyUnitTestEnv()
      expect(process.env.DATABASE_URL).toBe(NO_DATABASE)
      expect(process.env.PAYLOAD_DISABLE_DB_PUSH).toBe('true')
    })
  })
})
