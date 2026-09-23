'use client'

import { useMemo, useState } from 'react'

import type { DailyPoint } from '@/lib/analytics/queries'
import { formatCount, formatDay } from './theme'

/**
 * Daily visitors over the selected range.
 *
 * One series, deliberately. Page views and sessions are already in the tiles
 * above, and plotting them here would either need a second y-scale — which is
 * the single worst thing you can do to a reader — or add a series that says
 * nothing the headline number doesn't. So: visitors are the line, and the rest
 * live in the hover tooltip, which is where secondary values belong.
 *
 * Marks follow the house spec: 2px line, ~10% area wash, hairline gridlines one
 * step off the surface, an 8px end marker with a surface ring, and exactly one
 * direct label (the latest value). The axis carries everything else.
 */

const WIDTH = 720
const HEIGHT = 200
const PAD = { top: 16, right: 16, bottom: 26, left: 40 }

const PLOT_W = WIDTH - PAD.left - PAD.right
const PLOT_H = HEIGHT - PAD.top - PAD.bottom

/** Rounds an axis maximum up to a clean 1/2/5×10ⁿ number. */
function niceMax(value: number): number {
  if (value <= 0) return 4
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const normalized = value / magnitude
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return step * magnitude
}

export function TrafficChart({ points }: { points: DailyPoint[] }) {
  const [active, setActive] = useState<number | null>(null)

  const { max, coords, areaPath, linePath, ticks } = useMemo(() => {
    const peak = points.reduce((acc, point) => Math.max(acc, point.visitors), 0)
    const max = niceMax(peak)

    // A single point has no width to spread across; pin it to the middle so it
    // doesn't sit on the y-axis looking like a rendering bug.
    const step = points.length > 1 ? PLOT_W / (points.length - 1) : 0
    const coords = points.map((point, index) => ({
      x: points.length > 1 ? PAD.left + index * step : PAD.left + PLOT_W / 2,
      y: PAD.top + PLOT_H - (max > 0 ? (point.visitors / max) * PLOT_H : 0),
    }))

    const linePath = coords
      .map((c, index) => `${index === 0 ? 'M' : 'L'}${c.x.toFixed(2)},${c.y.toFixed(2)}`)
      .join(' ')

    const baseline = PAD.top + PLOT_H
    const areaPath = coords.length
      ? `${linePath} L${coords[coords.length - 1].x.toFixed(2)},${baseline} L${coords[0].x.toFixed(2)},${baseline} Z`
      : ''

    // Axis ticks stay whole numbers — visitors are countable, and on a quiet
    // day a half-step would round to the same label as the top of the axis
    // ("0 / 1 / 1"). The middle tick is dropped rather than faked when the
    // maximum is odd.
    const mid = max / 2
    const ticks =
      Number.isInteger(mid) && mid > 0 && mid < max ? [0, mid, max] : [0, max]

    return { max, coords, areaPath, linePath, ticks }
  }, [points])

  if (!points.length) return null

  const activePoint = active !== null ? points[active] : null
  const activeCoord = active !== null ? coords[active] : null
  const last = coords[coords.length - 1]
  const lastPoint = points[points.length - 1]

  // Keep the tooltip inside the card: flip it to the left of the cursor once
  // the active point passes the midpoint.
  const tooltipLeftPct = activeCoord ? (activeCoord.x / WIDTH) * 100 : 0
  const flip = tooltipLeftPct > 55

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width="100%"
        height="auto"
        role="img"
        aria-label={`Daily visitors, ${formatDay(points[0].day)} to ${formatDay(lastPoint.day)}`}
        style={{ display: 'block', overflow: 'visible' }}
        onMouseLeave={() => setActive(null)}
      >
        {/* Gridlines and their labels: recessive, solid, hairline. */}
        {ticks.map((tick) => {
          const y = PAD.top + PLOT_H - (max > 0 ? (tick / max) * PLOT_H : 0)
          return (
            <g key={tick}>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y}
                y2={y}
                stroke="var(--grid)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={PAD.left - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="var(--ink-faint)"
                fontSize={10}
              >
                {formatCount(tick)}
              </text>
            </g>
          )
        })}

        <path d={areaPath} fill="var(--series-wash)" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--series)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />

        {/* First and last day only — intermediate ticks would collide at 90 days. */}
        <text x={PAD.left} y={HEIGHT - 8} fill="var(--ink-faint)" fontSize={10}>
          {formatDay(points[0].day)}
        </text>
        <text
          x={WIDTH - PAD.right}
          y={HEIGHT - 8}
          textAnchor="end"
          fill="var(--ink-faint)"
          fontSize={10}
        >
          {formatDay(lastPoint.day)}
        </text>

        {/* Crosshair for the hovered day. */}
        {activeCoord && (
          <line
            x1={activeCoord.x}
            x2={activeCoord.x}
            y1={PAD.top}
            y2={PAD.top + PLOT_H}
            stroke="var(--ink-faint)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}

        {/* End marker: ≥8px, with a 2px surface ring so it reads over the line. */}
        <circle cx={last.x} cy={last.y} r={4} fill="var(--series)" stroke="var(--surface)" strokeWidth={2} />
        {activeCoord && active !== points.length - 1 && (
          <circle
            cx={activeCoord.x}
            cy={activeCoord.y}
            r={4}
            fill="var(--series)"
            stroke="var(--surface)"
            strokeWidth={2}
          />
        )}

        {/* The one direct label: the latest value. */}
        <text
          x={last.x}
          y={last.y - 10}
          textAnchor="end"
          fill="var(--ink)"
          fontSize={11}
          fontWeight={650}
        >
          {formatCount(lastPoint.visitors)}
        </text>

        {/* Full-height hit bands — a far bigger target than the 8px marks. */}
        {coords.map((coord, index) => {
          const bandWidth = coords.length > 1 ? PLOT_W / (coords.length - 1) : PLOT_W
          return (
            <rect
              key={points[index].day}
              x={coord.x - bandWidth / 2}
              y={PAD.top}
              width={bandWidth}
              height={PLOT_H}
              fill="transparent"
              onMouseEnter={() => setActive(index)}
            />
          )
        })}
      </svg>

      {activePoint && (
        <div
          role="status"
          style={{
            position: 'absolute',
            top: 0,
            left: `${tooltipLeftPct}%`,
            transform: flip ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
            pointerEvents: 'none',
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            borderRadius: '8px',
            padding: '8px 12px',
            fontSize: '0.78rem',
            lineHeight: 1.6,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 14px rgba(0,0,0,0.10)',
            zIndex: 2,
          }}
        >
          <strong style={{ display: 'block', marginBottom: 2 }}>{formatDay(activePoint.day)}</strong>
          <span style={{ color: 'var(--ink-muted)' }}>Visitors </span>
          {formatCount(activePoint.visitors)}
          <br />
          <span style={{ color: 'var(--ink-muted)' }}>Page views </span>
          {formatCount(activePoint.pageviews)}
          <br />
          <span style={{ color: 'var(--ink-muted)' }}>Sessions </span>
          {formatCount(activePoint.sessions)}
        </div>
      )}
    </div>
  )
}
