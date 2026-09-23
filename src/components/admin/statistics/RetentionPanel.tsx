'use client'

import { useCallback, useState } from 'react'
import { Button, toast } from '@payloadcms/ui'

import type { RetentionStatus } from '@/lib/analytics/purge'

import { formatCount } from './theme'

/**
 * Retention status plus the manual purge button.
 *
 * Deliberately shows what would be deleted *before* offering to delete it. A
 * destructive button whose effect you only learn afterwards is one people
 * either avoid or regret, and "delete old analytics" is exactly the kind of
 * action an operator should be able to predict.
 *
 * Worth knowing while reading this: the purge also runs on its own once a day,
 * triggered by salt rotation. This button is for doing it now and seeing the
 * result — the compliance guarantee does not depend on anyone pressing it.
 */

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function RetentionPanel({ initial }: { initial: RetentionStatus }) {
  const [status, setStatus] = useState(initial)
  const [busy, setBusy] = useState(false)

  const nothingToDo = status.expiredEvents === 0 && status.staleSalts === 0

  const handlePurge = useCallback(async () => {
    if (busy) return

    const confirmed = window.confirm(
      nothingToDo
        ? 'Nothing is past its retention window yet. Run the purge anyway?'
        : `Delete ${status.expiredEvents} analytics event(s) older than ${status.retentionDays} days` +
            `${status.staleSalts > 0 ? ` and ${status.staleSalts} expired hashing salt(s)` : ''}?` +
            '\n\nThis cannot be undone. Data inside the retention window is not touched.',
    )
    if (!confirmed) return

    setBusy(true)
    try {
      const response = await fetch('/api/admin/purge-analytics', {
        method: 'POST',
        credentials: 'include',
      })

      const body = (await response.json()) as {
        deletedEvents?: number
        deletedSalts?: number
        status?: RetentionStatus
        error?: string
      }

      if (!response.ok) {
        toast.error(body.error ?? 'Purge failed')
        return
      }

      if (body.status) setStatus(body.status)

      const events = body.deletedEvents ?? 0
      const salts = body.deletedSalts ?? 0
      toast.success(
        events === 0 && salts === 0
          ? 'Nothing needed deleting — everything is inside the retention window.'
          : `Deleted ${formatCount(events)} event(s)${salts > 0 ? ` and ${salts} expired salt(s)` : ''}.`,
      )
    } catch {
      toast.error('Purge failed')
    } finally {
      setBusy(false)
    }
  }, [busy, nothingToDo, status.expiredEvents, status.retentionDays, status.staleSalts])

  return (
    <section className="bh-card">
      <h2 className="bh-card__title">Data retention</h2>
      <p className="bh-card__hint">
        Analytics events are deleted after {status.retentionDays} days, and the daily hashing
        secrets after two. The clean-up runs by itself once a day — use this button only if you
        want it done now.
      </p>

      <div className="bh-card__body">
        <dl className="bh-retention">
          <div>
            <dt>Events stored</dt>
            <dd>{formatCount(status.totalEvents)}</dd>
          </div>
          <div>
            <dt>Oldest event</dt>
            <dd>{formatDate(status.oldestEventAt)}</dd>
          </div>
          <div>
            <dt>Past retention</dt>
            <dd className={status.expiredEvents > 0 ? 'bh-retention__due' : undefined}>
              {formatCount(status.expiredEvents)}
            </dd>
          </div>
          <div>
            <dt>Hashing secrets held</dt>
            <dd className={status.staleSalts > 0 ? 'bh-retention__due' : undefined}>
              {formatCount(status.saltsHeld)}
              {status.staleSalts > 0 ? ` (${status.staleSalts} expired)` : ''}
            </dd>
          </div>
        </dl>

        <div className="bh-retention__action">
          <Button buttonStyle="secondary" size="small" onClick={handlePurge} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete expired data now'}
          </Button>
          <span className="bh-retention__note">
            {nothingToDo
              ? 'Nothing is past its retention window.'
              : 'Only data past the window is removed.'}
          </span>
        </div>
      </div>
    </section>
  )
}
