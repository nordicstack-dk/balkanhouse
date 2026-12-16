import { createLogger } from '@/lib/log'
import { getPayloadClient } from '@/lib/payload'

import { retentionDays } from './contracts'

const log = createLogger('analytics')

/**
 * Enforces storage limitation (GDPR Art. 5(1)(e)) — not housekeeping, but the
 * mechanism that makes the privacy notice true.
 *
 * Two things expire on different clocks, for different reasons:
 *
 *  - **Salts, after 2 days.** This is the important one. While a day's salt
 *    exists, someone holding the database plus a suspect IP could recompute
 *    that day's hashes and confirm a visit. Once the salt is deleted that is
 *    impossible for anyone, forever. The salt outlives its own day by one so a
 *    request arriving just after a UTC midnight rollover still resolves.
 *
 *  - **Events, after the retention window** (90 days by default, see
 *    ANALYTICS_RETENTION_DAYS). By then the rows are already unlinkable; this
 *    stops indefinite accumulation.
 *
 * ── How this gets run ───────────────────────────────────────────────────────
 *
 * Two triggers, deliberately:
 *
 *  1. **Automatically**, once a day, piggybacked on salt rotation — see
 *     visitor-hash.ts. The first visitor of a new UTC day mints that day's salt,
 *     and that is the moment the previous ones are dropped. The safety property
 *     therefore holds without an external scheduler and without anyone
 *     remembering to do anything.
 *  2. **On demand**, from the button on the statistics dashboard, for an
 *     operator who wants to clear data now and see what was removed.
 *
 * The automatic path is what keeps the shop compliant; the button is for
 * visibility and control. If the shop receives no traffic at all for a long
 * stretch, the automatic purge does not fire either — nothing new is being
 * collected in that case, but expired rows do sit until the next visit or the
 * next button press.
 *
 * Deletes go through raw SQL: a set-based DELETE is one statement, where the
 * document API would page through tens of thousands of rows to do the same job.
 */

// `day <= cutoff` (not `<`): on day D the salts of D-2 and older go, so a
// salt is gone at most 48 h after its day ends, as the privacy page promises
// (audit item 29). With `<` the D-2 salt survived into D+1 (about 72 h).
const SALT_RETENTION_DAYS = 2

type Pool = {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{ rowCount?: number | null; rows: Record<string, unknown>[] }>
}

async function getPool(): Promise<Pool> {
  const payload = await getPayloadClient()
  const pool = (payload.db as unknown as { pool?: Pool }).pool
  if (!pool?.query) throw new Error('Postgres pool unavailable')
  return pool
}

/** The two cutoffs, derived from one clock read so they cannot disagree. */
function cutoffs(now: Date) {
  const days = retentionDays()
  return {
    days,
    events: new Date(now.getTime() - days * 24 * 60 * 60 * 1000),
    // Salts are keyed by a YYYY-MM-DD string, so this cutoff is compared as
    // text — correct, because ISO dates sort lexicographically.
    salts: new Date(now.getTime() - SALT_RETENTION_DAYS * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10),
  }
}

export type PurgeResult = {
  deletedEvents: number
  deletedSalts: number
  retentionDays: number
}

export async function purgeAnalytics(now: Date = new Date()): Promise<PurgeResult> {
  const pool = await getPool()
  const cutoff = cutoffs(now)

  const events = await pool.query(`DELETE FROM analytics_events WHERE occurred_at < $1`, [
    cutoff.events.toISOString(),
  ])
  const salts = await pool.query(`DELETE FROM analytics_salts WHERE day <= $1`, [cutoff.salts])

  const result: PurgeResult = {
    deletedEvents: events.rowCount ?? 0,
    deletedSalts: salts.rowCount ?? 0,
    retentionDays: cutoff.days,
  }

  log.info('purge complete', {
    ...result,
    eventCutoff: cutoff.events.toISOString(),
    saltCutoff: cutoff.salts,
  })

  return result
}

export type RetentionStatus = {
  retentionDays: number
  totalEvents: number
  /** Rows already past the window — what a purge would remove right now. */
  expiredEvents: number
  oldestEventAt: string | null
  saltsHeld: number
  staleSalts: number
}

/**
 * What the dashboard shows beside the purge button.
 *
 * The point is that the operator sees what the button would delete *before*
 * pressing it. A destructive action whose effect is invisible until afterwards
 * is one people either avoid or regret.
 */
export async function getRetentionStatus(now: Date = new Date()): Promise<RetentionStatus> {
  const pool = await getPool()
  const cutoff = cutoffs(now)

  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*) FROM analytics_events)::int                               AS total_events,
       (SELECT count(*) FROM analytics_events WHERE occurred_at < $1)::int        AS expired_events,
       (SELECT min(occurred_at) FROM analytics_events)                            AS oldest_event_at,
       (SELECT count(*) FROM analytics_salts)::int                                AS salts_held,
       (SELECT count(*) FROM analytics_salts WHERE day <= $2)::int                AS stale_salts`,
    [cutoff.events.toISOString(), cutoff.salts],
  )

  const row = rows[0] ?? {}
  const oldest = row.oldest_event_at

  return {
    retentionDays: cutoff.days,
    totalEvents: Number(row.total_events ?? 0),
    expiredEvents: Number(row.expired_events ?? 0),
    oldestEventAt: oldest instanceof Date ? oldest.toISOString() : (oldest as string | null) ?? null,
    saltsHeld: Number(row.salts_held ?? 0),
    staleSalts: Number(row.stale_salts ?? 0),
  }
}
