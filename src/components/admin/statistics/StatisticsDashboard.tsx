import type {
  BreakdownRow,
  DashboardData,
  FunnelStep,
  PageStat,
  ProductStat,
} from '@/lib/analytics/queries'
import { RANGE_OPTIONS, retentionDays } from '@/lib/analytics/contracts'

import { RetentionPanel } from './RetentionPanel'
import { TrafficChart } from './TrafficChart'
import { STATISTICS_CSS, formatCount, formatDuration, formatPercent } from './theme'

/**
 * The statistics dashboard.
 *
 * Presentation only — every number arrives already computed in `data`, so this
 * file can be rendered from a test or a story without a database.
 *
 * Two conventions run through it. Every chart is backed by a table view in a
 * `<details>`, so nothing is gated behind color or hover. And every panel says
 * in plain words what its number means, because the cookieless measurement has
 * real edges (see the note at the top of the page) and a metric whose caveat is
 * three files away will eventually be quoted without it.
 */

function Card({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section className="bh-card">
      <h2 className="bh-card__title">{title}</h2>
      {hint && <p className="bh-card__hint">{hint}</p>}
      <div className="bh-card__body">{children}</div>
    </section>
  )
}

function Tile({ label, value, meta }: { label: string; value: string; meta?: string }) {
  return (
    <section className="bh-card">
      <p className="bh-tile__label">{label}</p>
      <p className="bh-tile__value">{value}</p>
      {meta && <p className="bh-tile__meta">{meta}</p>}
    </section>
  )
}

function TableView({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <details className="bh-details">
      <summary>Table view</summary>
      <div className="bh-details__body">
        <table className="bh-table">
          <caption>{caption}</caption>
          {children}
        </table>
      </div>
    </details>
  )
}

type BarRow = { key: string; label: string; value: number; valueLabel: string; meta?: string }

/** Ranked horizontal bars, scaled against the largest row. */
function BarList({ rows, emptyLabel }: { rows: BarRow[]; emptyLabel: string }) {
  if (!rows.length) return <p className="bh-empty">{emptyLabel}</p>

  const max = rows.reduce((acc, row) => Math.max(acc, row.value), 0) || 1

  return (
    <ul className="bh-bars">
      {rows.map((row) => (
        <li key={row.key} className="bh-bars__row">
          <div className="bh-bars__head">
            <span className="bh-bars__label" title={row.label}>
              {row.label}
            </span>
            <span className="bh-bars__value">
              {row.valueLabel}
              {row.meta && <span className="bh-bars__meta"> · {row.meta}</span>}
            </span>
          </div>
          <div className="bh-bars__track">
            <div
              className="bh-bars__fill"
              style={{ width: `${Math.max((row.value / max) * 100, 1)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}

function TopPagesCard({ pages }: { pages: PageStat[] }) {
  return (
    <Card
      title="Hot pages"
      hint="Most-viewed pages in the period, with how long visitors actually spent reading each one."
    >
      <BarList
        emptyLabel="No page views recorded yet."
        rows={pages.map((page) => ({
          key: page.path,
          label: page.path,
          value: page.pageviews,
          valueLabel: formatCount(page.pageviews),
          meta: `${formatCount(page.visitors)} visitors · ${formatDuration(page.avgSeconds)}`,
        }))}
      />
      {pages.length > 0 && (
        <TableView caption="Hot pages">
          <thead>
            <tr>
              <th scope="col">Page</th>
              <th scope="col" className="num">
                Views
              </th>
              <th scope="col" className="num">
                Visitors
              </th>
              <th scope="col" className="num">
                Avg. time
              </th>
            </tr>
          </thead>
          <tbody>
            {pages.map((page) => (
              <tr key={page.path}>
                <td>{page.path}</td>
                <td className="num">{formatCount(page.pageviews)}</td>
                <td className="num">{formatCount(page.visitors)}</td>
                <td className="num">{formatDuration(page.avgSeconds)}</td>
              </tr>
            ))}
          </tbody>
        </TableView>
      )}
    </Card>
  )
}

function TopProductsCard({ products }: { products: ProductStat[] }) {
  return (
    <Card
      title="Hot products"
      hint="Ranked by product-page views. The cart rate beside each one is the share of those views that ended in an add to cart — a popular product with a weak rate is usually a price or photo problem, not a demand problem."
    >
      <BarList
        emptyLabel="No product views recorded yet."
        rows={products.map((product) => ({
          key: String(product.productId),
          label: product.title || product.sku,
          value: product.views,
          valueLabel: formatCount(product.views),
          meta: `${formatCount(product.addToCarts)} added · ${formatPercent(product.cartRate)} cart rate`,
        }))}
      />
      {products.length > 0 && (
        <TableView caption="Hot products">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col">SKU</th>
              <th scope="col" className="num">
                Views
              </th>
              <th scope="col" className="num">
                Added to cart
              </th>
              <th scope="col" className="num">
                Cart rate
              </th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr key={product.productId}>
                <td>{product.title || product.sku}</td>
                <td>{product.sku}</td>
                <td className="num">{formatCount(product.views)}</td>
                <td className="num">{formatCount(product.addToCarts)}</td>
                <td className="num">{formatPercent(product.cartRate)}</td>
              </tr>
            ))}
          </tbody>
        </TableView>
      )}
    </Card>
  )
}

function FunnelCard({ steps }: { steps: FunnelStep[] }) {
  const top = steps[0]?.sessions ?? 0

  return (
    <Card
      title="Where shoppers drop off"
      hint="Counted in visits, not people: one visit is one shopping attempt. Each bar is how many attempts got at least this far, so a visitor who adds straight from a category page still counts at “added to cart”."
    >
      {top === 0 ? (
        <p className="bh-empty">No visits recorded yet.</p>
      ) : (
        <ol className="bh-funnel">
          {steps.map((step, index) => {
            const previous = index > 0 ? steps[index - 1].sessions : null
            const dropped = previous !== null && previous > 0 ? 1 - step.sessions / previous : null

            return (
              <li key={step.key} className="bh-funnel__row">
                <div className="bh-funnel__head">
                  <span>{step.label}</span>
                  <span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatCount(step.sessions)}
                    </strong>
                    {dropped !== null && dropped > 0 && (
                      <span className="bh-funnel__drop"> · {formatPercent(dropped)} lost here</span>
                    )}
                  </span>
                </div>
                <div className="bh-funnel__track">
                  <div
                    className="bh-funnel__fill"
                    style={{
                      width: `${Math.max((step.sessions / top) * 100, 1)}%`,
                      background: `var(--funnel-${index + 1})`,
                    }}
                  />
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {top > 0 && (
        <TableView caption="Funnel by visit">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col" className="num">
                Visits
              </th>
              <th scope="col" className="num">
                Of all visits
              </th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step) => (
              <tr key={step.key}>
                <td>{step.label}</td>
                <td className="num">{formatCount(step.sessions)}</td>
                <td className="num">{formatPercent(top > 0 ? step.sessions / top : 0)}</td>
              </tr>
            ))}
          </tbody>
        </TableView>
      )}
    </Card>
  )
}

function BreakdownCard({
  title,
  hint,
  rows,
  emptyLabel,
}: {
  title: string
  hint?: string
  rows: BreakdownRow[]
  emptyLabel: string
}) {
  return (
    <Card title={title} hint={hint}>
      <BarList
        emptyLabel={emptyLabel}
        rows={rows.map((row) => ({
          key: row.label,
          label: row.label,
          value: row.visitors,
          valueLabel: formatCount(row.visitors),
        }))}
      />
    </Card>
  )
}

export function StatisticsDashboard({
  data,
  basePath,
}: {
  data: DashboardData
  /** Admin path this view lives at, so the range filter links back to itself. */
  basePath: string
}) {
  const { summary, repeat } = data
  const retention = retentionDays()

  const pagesPerSession =
    summary.sessions > 0 ? summary.pageviews / summary.sessions : 0

  return (
    <div className="bh-stats">
      <style>{STATISTICS_CSS}</style>

      <div className="bh-stats__head">
        <div>
          <h1 className="bh-stats__title">Statistics</h1>
          <p className="bh-stats__sub">
            Traffic and shopping behaviour for the last {data.days} days, measured without
            cookies and without tracking anyone between days.
          </p>
        </div>
        <nav className="bh-stats__ranges" aria-label="Date range">
          {RANGE_OPTIONS.map((option) => (
            <a
              key={option}
              className="bh-stats__range"
              href={`${basePath}?range=${option}`}
              aria-current={option === data.days ? 'true' : undefined}
            >
              {option} days
            </a>
          ))}
        </nav>
      </div>

      <p className="bh-stats__note">
        <strong>How this is measured.</strong> No cookies, no browser storage and no
        advertising networks are involved, so the shop needs no cookie banner. Visitors are
        counted by a one-way hash whose secret is thrown away every 24 hours — which means a
        person who visits on three days counts as three visitors here, and{' '}
        <em>nobody can be followed from one day to the next</em>. Raw events are deleted
        after {retention} days. Genuine loyalty is reported from orders instead, at the
        bottom of this page.
      </p>

      {data.empty && (
        <p className="bh-stats__note">
          <strong>Nothing collected yet.</strong> Numbers appear once the storefront has been
          visited. If this stays empty after real traffic, check that the site is deployed
          with the tracker in the storefront layout and that <code>/api/analytics/collect</code>{' '}
          is reachable.
        </p>
      )}

      <div className="bh-stats__grid bh-stats__kpis">
        <Tile
          label="Visitors"
          value={formatCount(summary.visitors)}
          meta={`${formatCount(summary.sessions)} visits · counted per day, not per person`}
        />
        <Tile
          label="Page views"
          value={formatCount(summary.pageviews)}
          meta={`${pagesPerSession.toFixed(1)} pages per visit`}
        />
        <Tile
          label="Time per visit"
          value={formatDuration(summary.avgSessionSeconds)}
          meta={`${formatDuration(summary.avgPageSeconds)} on an average page`}
        />
        <Tile
          label="Bounce rate"
          value={formatPercent(summary.bounceRate)}
          meta="Visits that saw a single page"
        />
        <Tile
          label="Came back same day"
          value={formatCount(summary.returnedSameDay)}
          meta="Visitors with a second visit that day"
        />
        <Tile
          label="Orders"
          value={formatCount(repeat.ordersInRange)}
          meta={`${formatCount(repeat.distinctCustomers)} customers · ${formatPercent(repeat.repeatRate)} were repeat buyers`}
        />
      </div>

      <div className="bh-stats__grid">
        <Card
          title="Visitors per day"
          hint="Hover any day for its page views and visits."
        >
          <TrafficChart points={data.series} />
        </Card>
      </div>

      <div className="bh-stats__grid bh-stats__halves">
        <TopPagesCard pages={data.topPages} />
        <TopProductsCard products={data.topProducts} />
      </div>

      <div className="bh-stats__grid bh-stats__halves">
        <FunnelCard steps={data.funnel} />
        <Card
          title="Do customers come back?"
          hint="From orders, not from tracking — the only honest way to measure loyalty when visitors are deliberately not followed across days. An order counts as repeat when that email ordered at least once before, at any time."
        >
          <div className="bh-stats__grid bh-stats__quarters" style={{ marginTop: 0 }}>
            <Tile
              label="Repeat purchase rate"
              value={formatPercent(repeat.repeatRate)}
              meta={`${formatCount(repeat.repeatOrders)} of ${formatCount(repeat.ordersInRange)} orders`}
            />
            <Tile
              label="Customers who ordered"
              value={formatCount(repeat.distinctCustomers)}
              meta="Distinct email addresses in this period"
            />
          </div>
        </Card>
      </div>

      <div className="bh-stats__grid bh-stats__quarters">
        <BreakdownCard
          title="Traffic sources"
          hint="The site that linked here. Only the host is kept."
          rows={data.sources}
          emptyLabel="No traffic yet."
        />
        <BreakdownCard
          title="Countries"
          hint="Country only — never city or region."
          rows={data.countries}
          emptyLabel="No traffic yet."
        />
        <BreakdownCard title="Devices" rows={data.devices} emptyLabel="No traffic yet." />
        <BreakdownCard title="Languages" rows={data.languages} emptyLabel="No traffic yet." />
      </div>

      {/* Housekeeping rather than a metric, so it sits below the numbers. */}
      <div className="bh-stats__grid">
        <RetentionPanel initial={data.retention} />
      </div>
    </div>
  )
}
