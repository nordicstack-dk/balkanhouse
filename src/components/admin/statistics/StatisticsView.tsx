import type { AdminViewServerProps } from 'payload'

import { redirect } from 'next/navigation'

import { DefaultTemplate } from '@payloadcms/next/templates'
import { Gutter } from '@payloadcms/ui'

import { isRangeDays } from '@/lib/analytics/contracts'
import { getDashboardData } from '@/lib/analytics/queries'
import { createLogger } from '@/lib/log'

import { StatisticsDashboard } from './StatisticsDashboard'

const log = createLogger('analytics')

/**
 * The /admin/statistics view.
 *
 * Payload renders a brand-new custom view bare, without the nav sidebar, so the
 * default template is applied here by hand from `initPageResult` — the same
 * props Payload's own Root passes to it. Without this the page loses the admin
 * chrome and reads as a different application.
 *
 * ⚠️ **This view must authenticate itself.** Payload does *not* protect custom
 * admin views: `Root` skips its auth redirect for any route registered under
 * `admin.components.views` (see `isCustomAdminView` in @payloadcms/next — the
 * docstring says it only matches views marked `public: true`, but the
 * implementation matches every custom view path, flag or no flag). Without the
 * guard below, `/admin/statistics` serves the whole dashboard to anyone on the
 * internet, no login required. Any future custom view needs the same guard.
 */
export async function StatisticsView({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, permissions, visibleEntities, locale } = initPageResult

  const adminRoute = req.payload.config.routes.admin
  const statisticsRoute = `${adminRoute}/statistics`

  if (!req.user || !permissions?.canAccessAdmin) {
    const loginRoute = req.payload.config.admin?.routes?.login ?? '/login'
    redirect(`${adminRoute}${loginRoute}?redirect=${encodeURIComponent(statisticsRoute)}`)
  }

  const rawRange = Array.isArray(searchParams?.range) ? searchParams.range[0] : searchParams?.range
  const days = isRangeDays(Number(rawRange)) ? Number(rawRange) : 30

  // The admin's content-locale selector decides which product titles are shown;
  // untranslated products fall back to the default locale inside the query.
  const localization = req.payload.config.localization
  const contentLocale =
    locale?.code ?? (localization ? localization.defaultLocale : 'ro')

  let content: React.ReactNode

  try {
    const data = await getDashboardData(days, contentLocale)
    content = (
      <StatisticsDashboard
        data={data}
        basePath={statisticsRoute}
      />
    )
  } catch (err) {
    // A missing table (the collection has not been pushed to this database yet)
    // or an unreachable pool should explain itself, not 500 the admin panel.
    log.error('statistics dashboard query failed', { err })
    content = (
      <div>
        <h1 style={{ fontSize: '1.5rem', margin: 0 }}>Statistics</h1>
        <p style={{ color: 'var(--theme-elevation-600, #5c5c5c)', maxWidth: '62ch', lineHeight: 1.6 }}>
          The statistics could not be loaded. This usually means the analytics tables do not
          exist in this database yet — they are created by the schema push that runs on
          deploy and on <code>pnpm dev</code>. The underlying error is in the server logs.
        </p>
      </div>
    )
  }

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={locale}
      params={params}
      payload={req.payload}
      permissions={permissions}
      req={req}
      searchParams={searchParams}
      user={req.user ?? undefined}
      visibleEntities={visibleEntities}
    >
      <Gutter>{content}</Gutter>
    </DefaultTemplate>
  )
}

