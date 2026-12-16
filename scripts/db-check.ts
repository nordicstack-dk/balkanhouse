import 'dotenv/config'

import { exitAfter, findMissingSchema } from './lib/schema-check'

/**
 * Read-only schema check (audit item 17). Connects with schema push DISABLED
 * and fails (exit 1) when the database lacks any table or column the current
 * Payload config needs. Runs before `next build` on Vercel, so a deploy whose
 * schema was never applied fails the build loudly instead of 500ing at runtime.
 *
 * It never changes the database. Apply schema changes deliberately with
 * `pnpm db:push` from an interactive terminal (see README).
 *
 * It also checks PAYLOAD_SECRET before connecting (review REV-2): on Vercel or
 * with NODE_ENV=production a short or placeholder secret fails here, i.e.
 * fails the build, instead of deploying and then 500ing every page. Local runs
 * against a dev database are not affected.
 */
process.env.PAYLOAD_DISABLE_DB_PUSH = 'true'

async function main() {
  exitAfter(120_000, 'db-check')
  // Imported after the env flag is set, so the config is built with push off.
  const { checkPayloadSecretForDeploy } = await import('../src/payload.config')
  try {
    checkPayloadSecretForDeploy()
  } catch (err) {
    console.error(`[db-check] FAILED: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  const { getPayloadClient } = await import('../src/lib/payload')
  console.log('[db-check] connecting (schema push disabled)...')
  const payload = await getPayloadClient()
  const missing = await findMissingSchema(payload)
  if (missing.length) {
    console.error(
      `[db-check] FAILED: the database is missing ${missing.length} table(s)/column(s) the code needs:\n  ` +
        missing.join('\n  ') +
        '\nApply the schema deliberately (pnpm db:push from an interactive terminal) before deploying.',
    )
    process.exit(1)
  }
  console.log('[db-check] OK: every table and column the config needs exists.')
  process.exit(0)
}

main().catch((err) => {
  console.error('[db-check] failed:', err)
  process.exit(1)
})
