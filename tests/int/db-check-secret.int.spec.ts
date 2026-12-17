import { spawnSync } from 'node:child_process'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// scripts/db-check.ts runs in the Vercel buildCommand before `next build`: a
// bad PAYLOAD_SECRET must fail it before it connects (review REV-2).

const root = path.resolve(__dirname, '../..')

function runDbCheck(env: Record<string, string>) {
  // Like a Vercel buildCommand: no NODE_ENV.
  const { NODE_OPTIONS: _drop, NODE_ENV: _noNodeEnv, ...parent } = process.env
  return spawnSync(process.execPath, ['--import', 'tsx/esm', 'scripts/db-check.ts'], {
    cwd: root,
    env: {
      ...parent,
      NODE_OPTIONS: '--no-deprecation',
      // tsx's disk cache is written without locking; parallel cold starts in CI
      // could read a half-written entry and run an empty module (exit 0).
      TSX_DISABLE_CACHE: '1',
      CI: '',
      // Unreachable on purpose: the check must fail before any connection.
      DATABASE_URL: 'postgres://no-test-database@127.0.0.1:1/none',
      BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_placeholder_not_a_token',
      ...env,
    } as unknown as NodeJS.ProcessEnv, // NODE_ENV deliberately absent
    encoding: 'utf8',
    timeout: 90_000,
  })
}

/** The child's output, shown when an exit-code assertion fails (no secret is printed by the script). */
function output(result: ReturnType<typeof runDbCheck>): string {
  return `signal=${result.signal} error=${result.error?.message ?? ''}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
}

// Each case boots tsx and loads the Payload config: allow for a busy machine.
describe('db:check PAYLOAD_SECRET gate', { timeout: 90_000 }, () => {
  it('fails a Vercel build with a short secret, before connecting, without printing it', () => {
    const result = runDbCheck({ VERCEL: '1', PAYLOAD_SECRET: 'weak-secret-123' })
    expect(result.status, output(result)).toBe(1)
    expect(result.stderr).toMatch(/\[db-check\] FAILED: \[config\] PAYLOAD_SECRET is shorter than 32/)
    expect(result.stdout).not.toMatch(/connecting/)
    expect(result.stdout + result.stderr).not.toContain('weak-secret-123')
  })

  it('fails a Vercel build with the .env.example placeholder', () => {
    const result = runDbCheck({ VERCEL: '1', PAYLOAD_SECRET: 'your-payload-secret-min-32-chars' })
    expect(result.status, output(result)).toBe(1)
    expect(result.stderr).toMatch(/placeholder/)
  })
})
