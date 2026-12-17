import { spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  PRODUCTION_OVERRIDE_FLAG,
  parseSeedAdminArgs,
  seedAdminInputProblem,
  seedAdminRefusal,
} from '../../scripts/lib/seed-admin-guard'

// scripts/seed-admin.ts guards (audit SUPPLY-8).

const LOCAL = 'postgres://bh:pw@127.0.0.1:54329/bh_dev'
const REMOTE = 'postgresql://user:pw@ep-cool-name-pooler.eu-central-1.aws.neon.tech/db?sslmode=verify-full'
const base = { DATABASE_URL: LOCAL, PAYLOAD_SECRET: 'x'.repeat(40) }
const goodPassword = 'correct-horse-battery-staple'

describe('seedAdminRefusal', () => {
  it('allows a local database in development', () => {
    expect(seedAdminRefusal(base, false)).toBeNull()
    expect(seedAdminRefusal({ ...base, DATABASE_URL: 'postgres://u:p@localhost/x' }, false)).toBeNull()
  })

  it('refuses a non-local database', () => {
    expect(seedAdminRefusal({ ...base, DATABASE_URL: REMOTE }, false)).toMatch(/not a local database/)
    expect(seedAdminRefusal({ ...base, DATABASE_URL: 'postgres://u:p@10.0.0.5/x' }, false)).toMatch(
      /not a local database/,
    )
    // A "localhost" lookalike is not local.
    expect(
      seedAdminRefusal({ ...base, DATABASE_URL: 'postgres://u:p@localhost.evil.example/x' }, false),
    ).toMatch(/not a local database/)
  })

  it('refuses production, Vercel and CI even with a local URL', () => {
    expect(seedAdminRefusal({ ...base, NODE_ENV: 'production' }, false)).toMatch(/NODE_ENV=production/)
    expect(seedAdminRefusal({ ...base, VERCEL: '1' }, false)).toMatch(/Vercel/)
    expect(seedAdminRefusal({ ...base, CI: 'true' }, false)).toMatch(/CI/)
  })

  it('refuses a missing or invalid DATABASE_URL', () => {
    expect(seedAdminRefusal({ PAYLOAD_SECRET: 'x' }, false)).toMatch(/DATABASE_URL is not set/)
    expect(seedAdminRefusal({ ...base, DATABASE_URL: 'not a url' }, false)).toMatch(/not a valid URL/)
  })

  it('the explicit flag overrides the environment checks', () => {
    expect(seedAdminRefusal({ ...base, DATABASE_URL: REMOTE, NODE_ENV: 'production', VERCEL: '1' }, true)).toBeNull()
  })
})

describe('seedAdminInputProblem', () => {
  it('requires an email and a password of at least 16 characters', () => {
    expect(seedAdminInputProblem(undefined, goodPassword)).toMatch(/No email/)
    expect(seedAdminInputProblem('not-an-email', goodPassword)).toMatch(/not valid/)
    expect(seedAdminInputProblem('a@example.com', undefined)).toMatch(/No password/)
    expect(seedAdminInputProblem('a@example.com', 'fifteen-chars!!')).toMatch(/at least 16/)
    expect(seedAdminInputProblem('a@example.com', 'sixteen-chars!!!')).toBeNull()
  })

  it('never echoes the password', () => {
    const problem = seedAdminInputProblem('a@example.com', 'short-secret')
    expect(problem).not.toContain('short-secret')
  })
})

describe('parseSeedAdminArgs', () => {
  it('reads args, falls back to env, and knows the override flag', () => {
    expect(parseSeedAdminArgs(['--email', 'a@example.com'], { SEED_ADMIN_PASSWORD: goodPassword })).toMatchObject({
      email: 'a@example.com',
      password: goodPassword,
      passwordFromArgv: false,
      allowProduction: false,
    })
    expect(
      parseSeedAdminArgs([`--email=b@example.com`, `--password=${goodPassword}`, PRODUCTION_OVERRIDE_FLAG], {}),
    ).toMatchObject({ email: 'b@example.com', password: goodPassword, passwordFromArgv: true, allowProduction: true })
    expect(parseSeedAdminArgs([], { SEED_ADMIN_EMAIL: 'c@example.com' }).email).toBe('c@example.com')
    expect(parseSeedAdminArgs(['--bogus'], {}).unknown).toEqual(['--bogus'])
  })
})

describe('scripts/seed-admin.ts process', { timeout: 60_000 }, () => {
  const root = path.resolve(__dirname, '../..')

  function run(env: Record<string, string>, args: string[] = []) {
    const { NODE_OPTIONS: _drop, ...parent } = process.env
    return spawnSync(process.execPath, ['--import', 'tsx/esm', 'scripts/seed-admin.ts', ...args], {
      cwd: root,
      env: { ...parent, NODE_OPTIONS: '--no-deprecation', TSX_DISABLE_CACHE: '1', CI: '', VERCEL: '', NODE_ENV: 'development', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    })
  }

  it('exits 1 for a remote DATABASE_URL before connecting, without printing the password', () => {
    const secret = 'do-not-print-this-password-123'
    const result = run({ DATABASE_URL: REMOTE, PAYLOAD_SECRET: 'x'.repeat(40), SEED_ADMIN_PASSWORD: secret }, [
      '--email',
      'owner@example.com',
    ])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/refusing to run: DATABASE_URL points at ep-cool-name-pooler/)
    expect(result.stdout + result.stderr).not.toContain(secret)
    expect(result.stdout + result.stderr).not.toContain('pw@')
  })

  it('exits 1 with NODE_ENV=production', () => {
    const result = run({ DATABASE_URL: LOCAL, PAYLOAD_SECRET: 'x'.repeat(40), NODE_ENV: 'production' }, [
      '--email',
      'owner@example.com',
    ])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/NODE_ENV=production/)
  })

  it('exits 1 for a short password before connecting', () => {
    const result = run(
      { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none', PAYLOAD_SECRET: 'x'.repeat(40), SEED_ADMIN_PASSWORD: 'short' },
      ['--email', 'owner@example.com'],
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/at least 16/)
  })
})
