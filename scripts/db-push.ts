import 'dotenv/config'

import { exitAfter, findMissingSchema } from './lib/schema-check'

/**
 * Push the Payload schema to the database in DATABASE_URL (development-style
 * push; this project has no migrations yet).
 *
 * Run it deliberately, from an interactive terminal, against the database you
 * mean to change. It refuses to run where it cannot work safely (audit item 17):
 * - on Vercel / CI: drizzle asks interactive questions (data loss, column
 *   renames) that hang without a TTY, and a build must not change production;
 * - with NODE_ENV=production: the Postgres adapter skips push entirely there,
 *   so the old script printed "done" without doing anything;
 * - with PAYLOAD_DISABLE_DB_PUSH=true.
 * After the push it verifies every table and column exists, and it fails
 * non-zero on a timeout, so an unanswered prompt can no longer exit 0.
 */
function refuse(reason: string): never {
  console.error(`[db-push] refusing to run: ${reason}`)
  process.exit(1)
}

async function main() {
  if (process.env.VERCEL || process.env.CI) {
    refuse('running on Vercel/CI. Apply schema changes from an interactive terminal instead.')
  }
  if (process.env.NODE_ENV === 'production') {
    refuse('NODE_ENV=production disables Payload schema push, so nothing would be pushed.')
  }
  if (process.env.PAYLOAD_DISABLE_DB_PUSH === 'true') {
    refuse('PAYLOAD_DISABLE_DB_PUSH=true is set.')
  }
  if (!process.stdin.isTTY) {
    refuse('no interactive terminal. Drizzle may ask questions (data loss, renames) that would hang.')
  }

  exitAfter(10 * 60_000, 'db-push')
  // Schema changes (ALTER TABLE, index builds) may take longer than the app's
  // 8 s per-query cap; the overall 10-minute timeout above still applies.
  process.env.DB_QUERY_TIMEOUT_MS = '0'
  const host = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? '').host
    } catch {
      return '(unparseable DATABASE_URL)'
    }
  })()
  console.log(`[db-push] pushing the schema to ${host} ...`)

  const { getPayloadClient } = await import('../src/lib/payload')
  const payload = await getPayloadClient()

  const missing = await findMissingSchema(payload)
  if (missing.length) {
    console.error(
      `[db-push] FAILED: after the push the database still lacks:\n  ${missing.join('\n  ')}`,
    )
    process.exit(1)
  }
  console.log('[db-push] done — schema verified: every table and column exists.')
  process.exit(0)
}

main().catch((err) => {
  console.error('[db-push] failed:', err)
  process.exit(1)
})
