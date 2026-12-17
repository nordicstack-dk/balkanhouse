/**
 * One-time setup for diacritic-insensitive, typo-tolerant product search.
 *
 * Enables the `unaccent` and `pg_trgm` Postgres extensions, defines an
 * IMMUTABLE unaccent wrapper (the built-in unaccent() is only STABLE and
 * therefore not indexable), and builds a GIN trigram index on the
 * normalized product title.
 *
 * Idempotent and non-destructive — safe to run repeatedly. Run once against
 * each environment's database:
 *
 *   pnpm setup:search
 *
 * The storefront falls back to in-process search until this has run, so
 * deploying the code before running this is safe.
 *
 * Run it again after every `pnpm db:push`: the push drops the trigram index,
 * because Payload's schema does not know it. Search keeps working without
 * the index, only slower.
 */
import dotenv from 'dotenv'
import path from 'path'
import { fileURLToPath } from 'url'

import { SEARCH_SETUP_STATEMENTS } from './lib/search-setup-sql'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env') })

async function getPayloadInstance() {
  const { getPayload } = await import('payload')
  const { default: config } = await import('../src/payload.config.js')
  return getPayload({ config: await config })
}

async function main() {
  const payload = await getPayloadInstance()
  const pool = (payload.db as unknown as { pool?: { query: (t: string) => Promise<unknown> } }).pool
  if (!pool?.query) {
    throw new Error('Postgres pool not available on payload.db')
  }

  for (const { label, sql } of SEARCH_SETUP_STATEMENTS) {
    process.stdout.write(`- ${label} ... `)
    await pool.query(sql)
    console.log('ok')
  }

  // Smoke-test the pieces so a bad environment fails loudly here, not at runtime.
  const check = (await pool.query(
    `SELECT bh_unaccent('Țuică') AS a, word_similarity('cozonak', bh_unaccent('Cozonac cu nucă')) AS sim`,
  )) as { rows: { a: string; sim: number }[] }
  const { a, sim } = check.rows[0]
  console.log(`\nVerification: bh_unaccent('Țuică') = '${a}' (expected 'tuica')`)
  console.log(`Verification: word_similarity('cozonak', 'cozonac cu nuca') = ${sim} (typo match)`)

  console.log('\nSearch setup complete.')
  process.exit(0)
}

main().catch((err) => {
  console.error('\nSearch setup failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
