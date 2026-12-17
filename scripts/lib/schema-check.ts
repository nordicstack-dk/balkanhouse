import { sql } from '@payloadcms/db-postgres'
import { getTableConfig, type PgTable } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { Payload } from 'payload'

/**
 * Compare the tables and columns Payload's config needs (its drizzle schema)
 * with what the connected database has, read from information_schema.
 *
 * Covers every collection, global, array, locale and relationship table, so a
 * forgotten push of a new field fails here instead of 500ing at runtime
 * (audit item 17). Read-only: it never changes the database.
 */
export async function findMissingSchema(payload: Payload): Promise<string[]> {
  const db = payload.db as unknown as {
    tables: Record<string, PgTable>
    drizzle: { execute: (query: unknown) => Promise<unknown> }
  }

  const result = await db.drizzle.execute(
    sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  )
  const resultUnknown = result as unknown
  const rows =
    (resultUnknown as { rows?: { table_name: string; column_name: string }[] }).rows ??
    (Array.isArray(resultUnknown)
      ? (resultUnknown as { table_name: string; column_name: string }[])
      : [])

  const existing = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!existing.has(row.table_name)) existing.set(row.table_name, new Set())
    existing.get(row.table_name)?.add(row.column_name)
  }

  const missing: string[] = []
  for (const table of Object.values(db.tables)) {
    const config = getTableConfig(table)
    const columns = existing.get(config.name)
    if (!columns) {
      missing.push(`${config.name} (table)`)
      continue
    }
    for (const column of config.columns) {
      if (!columns.has(column.name)) missing.push(`${config.name}.${column.name}`)
    }
  }
  return missing.sort()
}

/**
 * Exit non-zero if the script has not finished within `ms` (a hung prompt or
 * connection). Callers end every path with process.exit, so the timer never
 * delays a normal finish.
 *
 * The timer deliberately keeps the process alive. With tsx on Node 22+, module
 * loading runs on a background loader thread that does not hold the process
 * open; while the main thread awaited the Payload config, an unref'd timer let
 * Node see an empty event loop and exit silently with code 0 (seen in CI on
 * Linux). In the Vercel buildCommand that would pass db:check without checking.
 */
export function exitAfter(ms: number, label: string): NodeJS.Timeout {
  return setTimeout(() => {
    console.error(`[${label}] did not finish within ${Math.round(ms / 1000)} s — failing.`)
    process.exit(1)
  }, ms)
}
