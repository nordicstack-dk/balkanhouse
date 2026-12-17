/**
 * Statements for diacritic-insensitive, typo-tolerant product search: the
 * `unaccent` and `pg_trgm` extensions, an IMMUTABLE unaccent wrapper and a
 * trigram index on the product title. Idempotent. Used by
 * scripts/setup-search.ts and by the e2e product seed, so tests search the
 * database the same way production does.
 */
export const SEARCH_SETUP_STATEMENTS: { label: string; sql: string }[] = [
  {
    label: 'unaccent extension',
    sql: `CREATE EXTENSION IF NOT EXISTS unaccent`,
  },
  {
    label: 'pg_trgm extension',
    sql: `CREATE EXTENSION IF NOT EXISTS pg_trgm`,
  },
  {
    label: 'bh_unaccent() immutable wrapper',
    // Two-arg unaccent with an explicit dictionary is IMMUTABLE (the
    // single-arg form is only STABLE and cannot be indexed).
    sql: `CREATE OR REPLACE FUNCTION bh_unaccent(text)
            RETURNS text
            LANGUAGE sql
            IMMUTABLE PARALLEL SAFE
          AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, lower($1)) $$`,
  },
  {
    label: 'GIN trigram index on normalized title',
    // Non-CONCURRENTLY: products_locales is small and writes are rare
    // (admin-only). For a very large table, switch to CREATE INDEX
    // CONCURRENTLY (which must run outside a transaction).
    sql: `CREATE INDEX IF NOT EXISTS products_locales_title_trgm
            ON products_locales
            USING gin (bh_unaccent(title) gin_trgm_ops)`,
  },
]

type Queryable = { query: (sql: string) => Promise<unknown> }

/**
 * Runs the statements in order; `onStep` reports progress. `withIndex: false`
 * skips the trigram index: search works without it (only slower), and
 * Payload's schema push drops any index it does not know about, so processes
 * that start Payload in push mode should not depend on it.
 */
export async function applySearchSetup(
  pool: Queryable,
  { withIndex = true, onStep }: { withIndex?: boolean; onStep?: (label: string) => void } = {},
): Promise<void> {
  for (const { label, sql } of SEARCH_SETUP_STATEMENTS) {
    if (!withIndex && sql.trimStart().startsWith('CREATE INDEX')) continue
    onStep?.(label)
    await pool.query(sql)
  }
}
