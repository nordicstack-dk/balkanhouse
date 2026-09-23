import { createHash, randomBytes } from 'node:crypto'

import { runAfterResponse } from '@/lib/after-response'
import { getPayloadClient } from '@/lib/payload'
import { createLogger } from '@/lib/log'

const log = createLogger('analytics')

/**
 * Pseudonymous visitor identification, without storing anything on the
 * visitor's device and without ever persisting an IP address.
 *
 *   visitorHash = sha256(dailySalt + ip + userAgent + siteHost)
 *
 * The salt is random, regenerated every calendar day (UTC) and the old ones are
 * deleted when the next day's salt is minted. That rotation is the whole
 * privacy guarantee:
 *
 *  - Yesterday's salt no longer exists, so yesterday's hashes cannot be
 *    recomputed from an IP. Nobody — including us, including someone who steals
 *    the database — can work backwards from a stored hash to a person, or link
 *    the same person across two days.
 *  - The IP and User-Agent are used only as hash input, inside one request.
 *    They are never written to a column and never logged.
 *
 * This is the same construction Plausible and Fathom use, and it is what lets
 * the shop run analytics with no cookie banner (see docs/analytics-privacy.md).
 *
 * The cost of the guarantee, which the dashboard is explicit about: a visitor
 * who returns tomorrow is a brand-new visitor to us. Cross-day retention is
 * therefore reported from orders, not from tracking.
 */

const SALT_BYTES = 32

/**
 * Per-instance memo so a warm serverless instance hashes without a round trip.
 * Keyed by day, so the entry naturally goes stale at midnight rather than
 * needing invalidation.
 */
let cached: { day: string; salt: string } | null = null

/** Current UTC day as YYYY-MM-DD. UTC, not local, so instances agree. */
export function currentSaltDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/**
 * Fetches today's salt, creating it on first use.
 *
 * Several serverless instances can race to create the same day's row. The `day`
 * field is unique, so the losers' inserts fail — they re-read instead, and
 * everyone ends up with the same salt. Getting this wrong would split one day's
 * visitors across two salts and silently double the visitor count.
 */
export async function getDailySalt(day: string = currentSaltDay()): Promise<string> {
  if (cached?.day === day) return cached.salt

  const payload = await getPayloadClient()

  const existing = await payload.find({
    collection: 'analytics-salts',
    where: { day: { equals: day } },
    limit: 1,
    pagination: false,
    overrideAccess: true,
  })

  const found = existing.docs[0]?.salt
  if (found) {
    cached = { day, salt: found }
    return found
  }

  const salt = randomBytes(SALT_BYTES).toString('hex')

  try {
    await payload.create({
      collection: 'analytics-salts',
      data: { day, salt },
      overrideAccess: true,
    })
    cached = { day, salt }

    // Minting a new day's salt is exactly the moment the old ones stop being
    // needed, so retention is enforced here rather than by an external
    // scheduler. This runs at most once per day — whoever loses the insert race
    // below does not reach it — and after the response, so a visitor never
    // waits on a DELETE. The dashboard button is a manual trigger for the same
    // work; this path is what makes the guarantee hold on its own.
    await runAfterResponse(
      async () => {
        const { purgeAnalytics } = await import('./purge')
        await purgeAnalytics()
      },
      { reason: 'salt-rotation', day },
    )

    return salt
  } catch {
    // Lost the race — another instance inserted this day's salt first. Re-read
    // so we use theirs rather than a second salt for the same day.
    const retry = await payload.find({
      collection: 'analytics-salts',
      where: { day: { equals: day } },
      limit: 1,
      pagination: false,
      overrideAccess: true,
    })
    const raced = retry.docs[0]?.salt
    if (raced) {
      cached = { day, salt: raced }
      return raced
    }
    // Neither insert nor re-read produced a salt: the table is unreachable.
    // Surface it rather than inventing an ephemeral salt, which would silently
    // fragment the day's visitor counts.
    log.error('could not obtain a daily salt', { day })
    throw new Error('analytics salt unavailable')
  }
}

/**
 * Derives the day's pseudonymous id for one visitor.
 *
 * Truncated to 32 hex chars (128 bits) — collision-free at any volume this shop
 * will see, while keeping the rows small. `site` is mixed in so the same person
 * hashing on a different deployment does not produce the same id.
 */
export async function computeVisitorHash(input: {
  ip: string
  userAgent: string
  site: string
}): Promise<string> {
  const salt = await getDailySalt()
  return createHash('sha256')
    .update(`${salt}|${input.ip}|${input.userAgent}|${input.site}`)
    .digest('hex')
    .slice(0, 32)
}

/** Test seam — drops the memoized salt so a test can observe rotation. */
export function resetSaltCache(): void {
  cached = null
}
