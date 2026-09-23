/**
 * Design tokens for the statistics dashboard.
 *
 * The chart colors are a burgundy ramp derived from the shop's accent (#6b1d2a)
 * and **validated, not eyeballed** — every value below passed the data-viz
 * checks (OKLCH lightness band, chroma floor, monotone steps, ≥2:1 for the ramp
 * end nearest the surface, ≥3:1 for series marks) against a white admin surface
 * in light mode and #222 in dark:
 *
 *   series      light #a6444f (L .52) · dark #c6646c (L .62) — both ≥ 3:1
 *   funnel ramp light #e0a1a4 → #9c3b47 · dark #a03e49 → #e9a1a5, ΔL ≥ .06
 *
 * Re-run the validator before changing any of them; "it looks fine" is exactly
 * the judgement these numbers exist to replace.
 *
 * The dashboard plots a single series, so there is no categorical palette and
 * no legend — the chart title says what is plotted. Gold stays a chrome accent
 * (rules, headings) and never encodes data.
 */

/** Funnel step fills, light mode: lightest (widest step) to darkest. */
export const FUNNEL_RAMP_LIGHT = ['#e0a1a4', '#d3868a', '#c56a71', '#b4505a', '#9c3b47']

/** Funnel step fills, dark mode: stepped for the dark surface, not flipped. */
export const FUNNEL_RAMP_DARK = ['#a03e49', '#b7535d', '#ca6b73', '#db868b', '#e9a1a5']

/**
 * Scoped stylesheet. Colors are declared as custom properties so the two themes
 * swap in one place and the markup is written against roles.
 *
 * Payload stamps `data-theme` on <html> for its own toggle; the media query
 * covers the OS setting and is guarded so an explicit light stamp still wins.
 */
export const STATISTICS_CSS = `
.bh-stats {
  --series: #a6444f;
  --series-wash: rgba(166, 68, 79, 0.12);
  --accent: #c9a227;
  --grid: var(--theme-elevation-100, #ededed);
  --surface: var(--theme-elevation-0, #fff);
  --surface-sunk: var(--theme-elevation-50, #fafafa);
  --line: var(--theme-elevation-150, #e3e3e3);
  --ink: var(--theme-elevation-800, #1a1a1a);
  --ink-muted: var(--theme-elevation-600, #5c5c5c);
  --ink-faint: var(--theme-elevation-500, #8a8a8a);
  --track: var(--theme-elevation-100, #ededed);
  --funnel-1: ${FUNNEL_RAMP_LIGHT[0]};
  --funnel-2: ${FUNNEL_RAMP_LIGHT[1]};
  --funnel-3: ${FUNNEL_RAMP_LIGHT[2]};
  --funnel-4: ${FUNNEL_RAMP_LIGHT[3]};
  --funnel-5: ${FUNNEL_RAMP_LIGHT[4]};
}

@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme='light'])) .bh-stats {
    --series: #c6646c;
    --series-wash: rgba(198, 100, 108, 0.16);
    --funnel-1: ${FUNNEL_RAMP_DARK[0]};
    --funnel-2: ${FUNNEL_RAMP_DARK[1]};
    --funnel-3: ${FUNNEL_RAMP_DARK[2]};
    --funnel-4: ${FUNNEL_RAMP_DARK[3]};
    --funnel-5: ${FUNNEL_RAMP_DARK[4]};
  }
}

:root[data-theme='dark'] .bh-stats {
  --series: #c6646c;
  --series-wash: rgba(198, 100, 108, 0.16);
  --funnel-1: ${FUNNEL_RAMP_DARK[0]};
  --funnel-2: ${FUNNEL_RAMP_DARK[1]};
  --funnel-3: ${FUNNEL_RAMP_DARK[2]};
  --funnel-4: ${FUNNEL_RAMP_DARK[3]};
  --funnel-5: ${FUNNEL_RAMP_DARK[4]};
}

.bh-stats { color: var(--ink); padding-bottom: 48px; }

.bh-stats__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
}
.bh-stats__title { margin: 0; font-size: 1.5rem; line-height: 1.2; }
.bh-stats__sub { margin: 6px 0 0; color: var(--ink-muted); font-size: 0.85rem; max-width: 62ch; line-height: 1.5; }

/* Range filter: one row above the charts, current range pressed. */
.bh-stats__ranges { display: flex; gap: 6px; }
.bh-stats__range {
  display: inline-block;
  padding: 6px 14px;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 0.82rem;
  font-weight: 600;
  text-decoration: none;
  color: var(--ink-muted);
  background: var(--surface);
  white-space: nowrap;
}
.bh-stats__range[aria-current='true'] {
  border-color: var(--series);
  color: var(--series);
  background: var(--series-wash);
}

.bh-stats__note {
  margin: 20px 0 0;
  padding: 14px 18px;
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  border-radius: 8px;
  background: var(--surface-sunk);
  color: var(--ink-muted);
  font-size: 0.82rem;
  line-height: 1.6;
}
.bh-stats__note strong { color: var(--ink); }

.bh-stats__grid { display: grid; gap: 20px; margin-top: 24px; }
.bh-stats__halves { grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); }
.bh-stats__quarters { grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); }

/* The KPI row holds six tiles, so the column count is stepped through the
   divisors of six. auto-fit would happily leave a single orphan tile on a
   second row, which reads as a layout bug rather than a design. */
.bh-stats__kpis { grid-template-columns: 1fr; }
@media (min-width: 560px) { .bh-stats__kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (min-width: 900px) { .bh-stats__kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 1500px) { .bh-stats__kpis { grid-template-columns: repeat(6, minmax(0, 1fr)); } }

.bh-card {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  padding: 18px 20px;
  min-width: 0;
}
.bh-card__title { margin: 0; font-size: 0.95rem; font-weight: 700; }
.bh-card__hint { margin: 4px 0 0; color: var(--ink-muted); font-size: 0.78rem; line-height: 1.5; }
.bh-card__body { margin-top: 16px; }

/* Stat tile: label, then the figure, then one line of context. */
.bh-tile__label {
  margin: 0;
  color: var(--ink-muted);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.bh-tile__value {
  margin: 8px 0 0;
  font-size: 2rem;
  font-weight: 650;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
}
.bh-tile__meta { margin: 6px 0 0; color: var(--ink-faint); font-size: 0.76rem; line-height: 1.45; }

/* Ranked bar list: the bar is a track-relative magnitude, label above it. */
.bh-bars { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.bh-bars__row { display: grid; gap: 5px; min-width: 0; }
.bh-bars__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 0.82rem;
  min-width: 0;
}
.bh-bars__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  color: var(--ink);
}
.bh-bars__value {
  flex: none;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  color: var(--ink);
}
.bh-bars__meta { color: var(--ink-faint); font-weight: 400; font-size: 0.76rem; }
.bh-bars__track { height: 8px; border-radius: 999px; background: var(--track); overflow: hidden; }
/* 4px rounded data-end, square at the baseline. */
.bh-bars__fill {
  height: 100%;
  background: var(--series);
  border-radius: 0 4px 4px 0;
  min-width: 2px;
}

/* Funnel: one ordinal step per stage, each labelled with its own drop-off. */
.bh-funnel { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.bh-funnel__row { display: grid; gap: 5px; }
.bh-funnel__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 0.82rem;
}
.bh-funnel__drop { color: var(--ink-faint); font-size: 0.76rem; }
.bh-funnel__track { height: 22px; background: var(--track); border-radius: 4px; overflow: hidden; }
.bh-funnel__fill { height: 100%; border-radius: 0 4px 4px 0; min-width: 3px; }

.bh-empty { color: var(--ink-faint); font-size: 0.82rem; margin: 0; padding: 8px 0; }

/* Retention panel: the counters the purge button acts on. */
.bh-retention {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 14px 20px;
  margin: 0;
}
.bh-retention > div { min-width: 0; }
.bh-retention dt {
  margin: 0;
  color: var(--ink-muted);
  font-size: 0.76rem;
  font-weight: 600;
}
.bh-retention dd {
  margin: 4px 0 0;
  font-size: 1.05rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
/* Amber, not red: data awaiting clean-up is expected, not an error. */
.bh-retention__due { color: var(--accent); }
.bh-retention__action {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--grid);
}
/* Payload's Button carries its own bottom margin inside a form context. */
.bh-retention__action .btn { margin: 0; }
.bh-retention__note { color: var(--ink-faint); font-size: 0.78rem; }

/* Table view — the non-color channel for every chart on the page. */
.bh-table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
.bh-table th, .bh-table td { text-align: left; padding: 7px 10px 7px 0; border-bottom: 1px solid var(--grid); }
.bh-table th { color: var(--ink-muted); font-weight: 600; font-size: 0.76rem; }
.bh-table td.num, .bh-table th.num { text-align: right; font-variant-numeric: tabular-nums; padding-right: 0; }
.bh-table caption { text-align: left; color: var(--ink-muted); font-size: 0.78rem; padding-bottom: 8px; }

.bh-details { margin-top: 14px; }
.bh-details > summary {
  cursor: pointer;
  color: var(--ink-muted);
  font-size: 0.78rem;
  list-style: revert;
}
.bh-details > summary:hover { color: var(--ink); }
.bh-details__body { margin-top: 10px; }
`

const integer = new Intl.NumberFormat('en-GB')
const oneDecimal = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})

export function formatCount(value: number): string {
  return integer.format(Math.round(value))
}

/** Percentages are shown to one decimal below 10% so small rates stay readable. */
export function formatPercent(ratio: number): string {
  const pct = ratio * 100
  if (!Number.isFinite(pct)) return '—'
  return pct < 10 && pct > 0 ? `${oneDecimal.format(pct)}%` : `${Math.round(pct)}%`
}

/** Compact duration: `0s`, `47s`, `3m 12s`. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  const total = Math.round(seconds)
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`
}

/** `22 Sep` — short enough for an axis tick. */
export function formatDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return day
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
