"use client";

import { memo, useMemo } from "react";
import { recordedAtDateKey } from "../../lib/format";
import type { PriceHistoryEntry } from "../ProductPrices/types";

interface MiniSparklineProps {
  history?: PriceHistoryEntry[];
  /** Keep only the newest N daily points. */
  days?: number;
  className?: string;
}

// The box is h-10 w-24 (40x96 px); the viewBox matches it 1:1.
const VIEW_WIDTH = 96;
const VIEW_HEIGHT = 40;
// Keeps a 2px stroke at the extremes from being clipped.
const PAD = 2;
// Site palette: gain = emerald-600, loss = rose-600 (globals.css --pf-gain/--pf-loss).
const GAIN_STROKE = "#059669";
const LOSS_STROKE = "#e11d48";

// Pulsing wavy line shown while price history is loading or unavailable.
// Reads as "we're drawing a sparkline" instead of a dead grey rectangle.
function SparklineSkeleton({ className = "" }: { className?: string }) {
  return (
    <div className={`h-10 w-24 ${className}`} aria-hidden>
      <svg
        viewBox="0 0 96 40"
        className="h-full w-full animate-pulse"
        preserveAspectRatio="none"
      >
        <path
          d="M0 28 L12 22 L24 30 L36 18 L48 26 L60 14 L72 22 L84 12 L96 18"
          fill="none"
          stroke="#cbd5e1"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export type SparklinePath = { points: string; isUp: boolean };

/**
 * One point per UTC day (the first row of a day wins, as before), newest
 * `days` kept, scaled into the 96x40 box between the series' own min and max.
 * Null when there are fewer than two daily points.
 *
 * Scale-invariant on purpose: multiplying every price by an exchange rate
 * changes neither the points nor isUp, so no currency input is needed.
 */
export function buildSparklinePath(
  history: PriceHistoryEntry[] | undefined,
  days: number
): SparklinePath | null {
  if (!history || history.length < 2) return null;

  const priceByDay = new Map<string, number>();
  for (const entry of history) {
    const dayKey = recordedAtDateKey(entry.recorded_at);
    if (dayKey === null || priceByDay.has(dayKey)) continue;
    if (!Number.isFinite(entry.usd_price)) continue;
    priceByDay.set(dayKey, entry.usd_price);
  }

  const prices = Array.from(priceByDay.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-days)
    .map(([, price]) => price);
  if (prices.length < 2) return null;

  let min = prices[0];
  let max = prices[0];
  for (const price of prices) {
    if (price < min) min = price;
    if (price > max) max = price;
  }

  const span = max - min;
  const stepX = (VIEW_WIDTH - PAD * 2) / (prices.length - 1);
  const usableHeight = VIEW_HEIGHT - PAD * 2;
  const points = prices
    .map((price, index) => {
      const x = PAD + index * stepX;
      const y =
        span === 0
          ? VIEW_HEIGHT / 2
          : PAD + (1 - (price - min) / span) * usableHeight;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  return { points, isUp: prices[prices.length - 1] >= prices[0] };
}

function MiniSparkline({ history, days = 7, className = "" }: MiniSparklineProps) {
  const path = useMemo(() => buildSparklinePath(history, days), [history, days]);

  if (!path) {
    return <SparklineSkeleton className={className} />;
  }

  return (
    <div className={`h-10 w-24 ${className}`}>
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        className="h-full w-full"
        aria-hidden="true"
        focusable="false"
      >
        <polyline
          points={path.points}
          fill="none"
          stroke={path.isUp ? GAIN_STROKE : LOSS_STROKE}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

// memo: a currency or timeframe change re-renders the card, but the
// sparkline's props (history array identity, days) do not change.
export default memo(MiniSparkline);
