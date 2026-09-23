import type { ServerProps } from 'payload'

/**
 * Sidebar entry for the statistics view.
 *
 * Custom admin views are not collections, so Payload has nothing to put in the
 * nav for them — without this the dashboard exists only for whoever knows the
 * URL. Rendered through `afterNavLinks`, styled with Payload's own nav classes
 * so it sits with the built-in links rather than beside them.
 */
export function StatisticsNavLink({ payload }: ServerProps) {
  const adminRoute = payload?.config?.routes?.admin ?? '/admin'

  return (
    <div style={{ marginTop: '12px' }}>
      <span
        style={{
          display: 'block',
          padding: '0 0 6px',
          fontSize: '0.7rem',
          fontWeight: 700,
          letterSpacing: '0.06em',
          textTransform: 'uppercase',
          color: 'var(--theme-elevation-500, #8a8a8a)',
        }}
      >
        Insights
      </span>
      <a
        href={`${adminRoute}/statistics`}
        style={{
          display: 'block',
          padding: '4px 0',
          textDecoration: 'none',
          color: 'currentColor',
        }}
      >
        Statistics
      </a>
    </div>
  )
}
