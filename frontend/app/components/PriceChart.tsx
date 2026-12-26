"use client";

import React, { useId, useMemo, useState, memo } from "react";
import { createPortal } from "react-dom";
import { useCurrency } from "../context/CurrencyContext";
import { convertUsd, type Currency } from "../lib/currency";
import { formatDateOnly, formatMoney, formatMonthDay, formatSignedPercent } from "../lib/format";
import {
  DAY_MS,
  RETURN_WINDOW_DAYS,
  dateKeyUtcMs,
  findMaxDrawdown,
  getReturnPercent,
  percentChange,
  rangePoints,
  toDailyPoints,
} from "../lib/marketMath";
import { PRICE_STALENESS_TOLERANCE_DAYS, utcMidnightMs } from "../lib/marketPulse";
import {
  ResponsiveContainer,
  Area,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Line,
  ComposedChart,
  ReferenceLine,
} from "recharts";
import { buildVolumeSeries } from "../lib/marketData";
import type { ProductReturnMetrics, SalesHistoryEntry } from "./ProductPrices/types";
import { describeValues } from "./charts/describeValues";
import type { ChartTooltipProps } from "./charts/tooltipProps";

type PriceHistoryEntry = {
  usd_price: number;
  recorded_at: string;
};

type ChartPoint = {
  /** UTC day, YYYY-MM-DD: the calendar of recorded_at, the returns and the sales figures. */
  day: string;
  price: number | null;
  trend: number | null;
  volume?: number;
  volumeIsWeekly?: boolean;
};

function createYAxisTicks(min: number, max: number, tickCount = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return [0, 25, 50, 75, 100];
  }

  if (max <= min) {
    return [min];
  }

  const step = (max - min) / (tickCount - 1);
  const ticks = Array.from({ length: tickCount }, (_, index) => min + step * index);

  // Recharts may warn on duplicate tick keys if nearly identical values survive float math.
  // Round + dedupe to keep each rendered tick unique.
  const uniqueTicks: number[] = [];
  const seen = new Set<string>();

  for (const tick of ticks) {
    const rounded = Number(tick.toFixed(6));
    const key = rounded.toFixed(6);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueTicks.push(rounded);
    }
  }

  return uniqueTicks;
}

/**
 * Whole dollars, or cents when the ticks are less than a dollar apart and
 * whole dollars would print the same label more than once.
 */
function tickDecimals(ticks: number[]): 0 | 2 {
  return ticks.length > 1 && ticks[1] - ticks[0] < 1 ? 2 : 0;
}

// The tick line and its gap, then about 6 px a character at font size 11.
function yAxisWidth(labels: string[]): number {
  const longest = Math.max(0, ...labels.map((label) => label.length));
  return Math.max(56, Math.ceil(8 + longest * 6.1));
}

// Module scope so Recharts gets the same component type on every render
// (review F056).
export function PriceTooltip({
  active,
  payload,
  label,
  currency,
  hasVolume,
  announceIn,
}: ChartTooltipProps & {
  currency: Currency;
  hasVolume: boolean;
  /** A live region that is always on the page. The tooltip itself comes and goes, so it would not be read out. */
  announceIn?: HTMLElement | null;
}) {
  if (!active || !payload || !payload.length) return null;

  // With volume bars enabled the payload gains a "volume" entry, so find
  // the price entry explicitly instead of relying on payload order.
  const priceEntry = payload.find((entry) => entry.dataKey === "price");
  if (!priceEntry) return null;

  const day = typeof label === "string" ? formatDateOnly(label, label) : label;
  const announce = (text: string) => announceIn && createPortal(`${day}: ${text}`, announceIn);
  if (typeof priceEntry.value !== "number") return announce("no price");

  const point = (priceEntry.payload ?? {}) as { volume?: unknown; volumeIsWeekly?: boolean };
  const price = formatMoney(priceEntry.value, currency);
  const sales =
    hasVolume && typeof point.volume === "number"
      ? `${point.volume} sold${point.volumeIsWeekly ? " (week)" : ""}`
      : null;

  return (
    <div className="bg-slate-900 text-white px-4 py-3 rounded-lg shadow-xl border-2 border-blue-500">
      {announce(sales ? `${price}, ${sales}` : price)}
      <p className="text-xs font-semibold text-slate-300 mb-1">{day}</p>
      <p className="text-lg font-bold">
        <span className="text-blue-400">{price}</span>
        {currency === "CAD" && (
          <span className="text-xs text-slate-400 ml-1">at today&apos;s rate</span>
        )}
      </p>
      {sales && <p className="text-xs text-slate-300 mt-1 tabular-nums">{sales}</p>}
    </div>
  );
}

export function PriceDot({
  cx,
  cy,
  payload,
}: {
  cx?: number;
  cy?: number;
  payload?: { price: number | null };
}) {
  if (!payload || payload.price === null) return null;
  return (
    <circle
      cx={cx}
      cy={cy}
      r={3}
      fill="#3b82f6"
      stroke="#fff"
      strokeWidth={1.5}
      className="transition-all hover:r-5"
    />
  );
}

type DayPrice = { day: string; price: number | null };

/**
 * One entry per UTC day of the range, from `days` days ago up to today. A day
 * without a price shows the last one before it, as long as that would still
 * count as current; past that the line stops rather than drawing a flat price
 * for days on which nothing was recorded.
 */
function fillDays(points: ReturnType<typeof rangePoints>["points"], days: number, now: Date): DayPrice[] {
  const todayMs = utcMidnightMs(now);
  const startMs = todayMs - days * DAY_MS;
  const priceByDay = new Map(points.map((point) => [point.dateKey, point.price]));

  // The price a return starts from can be a few days older than the range.
  const first = points[0];
  const firstMs = first ? dateKeyUtcMs(first.dateKey)! : null;
  let last = firstMs !== null && firstMs < startMs ? { ms: firstMs, price: first.price } : null;

  const result: DayPrice[] = [];
  for (let ms = startMs; ms <= todayMs; ms += DAY_MS) {
    const day = new Date(ms).toISOString().slice(0, 10);
    const price = priceByDay.get(day);
    if (price !== undefined) last = { ms, price };
    const isCurrent = last !== null && ms - last.ms <= PRICE_STALENESS_TOLERANCE_DAYS * DAY_MS;
    result.push({ day, price: isCurrent ? last!.price : null });
  }
  return result;
}

/** Longer ranges draw one point per this many days. */
const POINT_EVERY_DAYS = { "7D": 1, "1M": 1, "3M": 2, "6M": 3, "1Y": 7 } as const;

/**
 * Memoized PriceChart component - only re-renders when its props or the
 * display currency change
 */
const PriceChart = memo(function PriceChart({
  data,
  range,
  height = 200,
  heightClassName,
  releaseDate,
  salesHistory,
  returns,
  maxDrawdown1Y,
  priceWithheld = false,
}: {
  /** At least the range and its starting price (getHistoryStartDate), oldest first. */
  data: PriceHistoryEntry[];
  range: "7D" | "1M" | "3M" | "6M" | "1Y";
  height?: number;
  /**
   * Responsive plot height as CSS classes, e.g. "h-[150px] md:h-[200px]".
   * When set it replaces `height`, so the first paint already has the right
   * size on every screen (no measure-then-resize on phones, F073).
   */
  heightClassName?: string;
  releaseDate?: string;
  salesHistory?: SalesHistoryEntry[];
  /**
   * The figures printed beside the chart. The chart repeats them instead of
   * measuring again, because its history can be newer than they are. Left out,
   * it measures them itself by the same rules.
   */
  returns?: ProductReturnMetrics | null;
  maxDrawdown1Y?: number | null;
  /** The site shows no current price, so a change up to "now" is withheld too. */
  priceWithheld?: boolean;
}) {
  const { currency, exchangeRate } = useCurrency();
  const summaryId = useId();
  const [liveRegion, setLiveRegion] = useState<HTMLElement | null>(null);

  const days = RETURN_WINDOW_DAYS[range];

  // Everything from here to chartDataWithTrend is in USD and does not depend on
  // the currency, so a USD/CAD toggle does not parse and bucket the history
  // again (F073). displayData applies the rate once.
  const { dailyRange, slicedData } = useMemo(() => {
    const now = new Date();
    const dailyRange = rangePoints(toDailyPoints(data), days, now);
    return { dailyRange, slicedData: fillDays(dailyRange.points, days, now) };
  }, [data, days]);

  // Opt-in sales-volume series. Only computed when the salesHistory prop is
  // provided; without it the chart renders exactly as before.
  const volumeSeries = useMemo(() => {
    if (!salesHistory || salesHistory.length === 0) return null;
    return buildVolumeSeries(salesHistory, range);
  }, [salesHistory, range]);

  // An empty series (nothing in the window has a figure) must render exactly
  // like the no-volume path rather than as a row of zero bars.
  const hasVolume = volumeSeries !== null && volumeSeries.length > 0;

  // Merge volume into the calendar the chart iterates.
  // Volume is never forward-filled. Dates without a figure get `undefined`,
  // not 0, so there is no bar and no "0 sold" where we simply have no data.
  // Days on which nothing sold are 0 in the series itself.
  const slicedDataWithVolume = useMemo<ChartPoint[]>(() => {
    if (!volumeSeries || volumeSeries.length === 0) {
      return slicedData.map((point) => ({ ...point, trend: null }));
    }

    const volumeByDate = new Map(volumeSeries.map((point) => [point.date, point]));
    const isWeeklySeries = volumeSeries.some((point) => point.isWeekly);

    return slicedData.map((point) => {
      const volumePoint = volumeByDate.get(point.day);
      return {
        ...point,
        trend: null,
        volume: volumePoint ? volumePoint.volume : undefined,
        volumeIsWeekly: volumePoint ? volumePoint.isWeekly : isWeeklySeries,
      };
    });
  }, [slicedData, volumeSeries]);

  // From the daily prices, never from the thinned points below: those skip most
  // first prices, peaks and troughs.
  const drawdown = useMemo(() => {
    const { points } = dailyRange;
    const found = findMaxDrawdown(points.map((point) => point.price));
    return found && {
      percent: found.percent,
      peakDay: points[found.peakIndex].dateKey,
      troughDay: points[found.troughIndex].dateKey,
    };
  }, [dailyRange]);

  const releaseDay = releaseDate?.split("T")[0].split(" ")[0] ?? null;

  // Draw fewer points on longer ranges to reduce jaggedness
  const chartData = useMemo<ChartPoint[]>(() => {
    const step = POINT_EVERY_DAYS[range];
    if (step === 1) return slicedDataWithVolume;

    // One point for every `step` days, plus the days a figure or a marker
    // refers to: the first price, the ends of the largest fall, the highest and
    // lowest price, the release. Those never replace a regular point: two kept
    // points further apart than a week would put two weeks of sales in one bar.
    const prices = slicedDataWithVolume.flatMap(({ price }) => (price === null ? [] : [price]));
    const highest = Math.max(...prices);
    const lowest = Math.min(...prices);
    const marked = new Set([
      slicedDataWithVolume.find(({ price }) => price !== null)?.day,
      slicedDataWithVolume.find(({ price }) => price === highest)?.day,
      slicedDataWithVolume.find(({ price }) => price === lowest)?.day,
      drawdown?.peakDay,
      drawdown?.troughDay,
      releaseDay,
    ]);
    const last = slicedDataWithVolume.length - 1;
    const isKept = ({ day }: ChartPoint, index: number) =>
      index % step === 0 || index === last || marked.has(day);

    if (!hasVolume) return slicedDataWithVolume.filter(isKept);

    // With volume present, skipped points must roll their volume into the
    // next retained point so no sold units are ever dropped.
    const result: ChartPoint[] = [];
    let carriedVolume = 0;
    let carriedWeekly = false;
    // Uncovered dates carry `undefined`, which must stay undefined rather than
    // collapsing to a 0 bar, so track whether anything real was rolled up.
    let carriedHasData = false;

    for (let index = 0; index < slicedDataWithVolume.length; index += 1) {
      const point = slicedDataWithVolume[index];
      const retained = isKept(point, index);
      const hasOwnVolume = typeof point.volume === "number";

      if (retained) {
        result.push({
          ...point,
          volume:
            hasOwnVolume || carriedHasData
              ? (point.volume ?? 0) + carriedVolume
              : undefined,
          volumeIsWeekly: Boolean(point.volumeIsWeekly) || carriedWeekly,
        });
        carriedVolume = 0;
        carriedWeekly = false;
        carriedHasData = false;
      } else {
        carriedVolume += point.volume ?? 0;
        carriedWeekly = carriedWeekly || Boolean(point.volumeIsWeekly);
        carriedHasData = carriedHasData || hasOwnVolume;
      }
    }

    return result;
  }, [slicedDataWithVolume, range, hasVolume, drawdown, releaseDay]);

  const chartDataWithTrend = useMemo<ChartPoint[]>(() => {
    const lookback = range === "7D" ? 3 : range === "1M" ? 5 : range === "3M" ? 10 : 14;
    const window: number[] = [];

    return chartData.map((point) => {
      if (point.price === null) {
        // An average across a gap would draw a move nobody recorded.
        window.length = 0;
        return { ...point, trend: null };
      }

      window.push(point.price);
      if (window.length > lookback) {
        window.shift();
      }

      const trend = window.reduce((sum, value) => sum + value, 0) / window.length;
      return { ...point, trend };
    });
  }, [chartData, range]);

  // The only currency-dependent step. Linear, so converting the finished USD
  // series equals converting every input row, and costs one pass.
  const displayData = useMemo<ChartPoint[]>(() => {
    if (currency !== "CAD") return chartDataWithTrend;
    return chartDataWithTrend.map((point) => ({
      ...point,
      price: convertUsd(point.price, currency, exchangeRate),
      trend: convertUsd(point.trend, currency, exchangeRate),
    }));
  }, [chartDataWithTrend, currency, exchangeRate]);

  // Show "Only Xd of data" badge only for newly released products whose data
  // starts partway through the visible range (i.e., the first entry is null).
  const dataAvailability = useMemo(() => {
    const firstDataIndex = slicedData.findIndex(d => d.price !== null);
    // Nothing usable anywhere in the window — a short range on a product whose
    // last reading predates it. Both gap checks below key off a real data
    // point, so without this the range reads as complete and the chart draws
    // an empty grid against the synthetic $0-$100 fallback axis, which looks
    // like a price range rather than an absence of one.
    const hasNoData = firstDataIndex === -1;
    const hasLeadingGap = firstDataIndex > 0;
    // A trailing gap is what staleness looks like on a chart, and it was the
    // one shape this badge could not see: the fill used to run to the right
    // edge, so the series always ended in data. Now that the fill expires,
    // check both ends.
    const lastDataIndex = slicedData.length - 1 - [...slicedData].reverse()
      .findIndex(d => d.price !== null);
    const hasTrailingGap =
      firstDataIndex >= 0 && lastDataIndex < slicedData.length - 1;
    // Days from the first to the last, as "days since release" counts them.
    const daysCovered = Math.max(1, lastDataIndex - firstDataIndex);

    return {
      isIncomplete: hasNoData || hasLeadingGap || hasTrailingGap,
      hasNoData,
      hasTrailingGap,
      actualDays: daysCovered,
    };
  }, [slicedData]);

  // Calculate min and max for better Y-axis domain
  const priceStats = useMemo(() => {
    const prices = displayData
      .flatMap((d) => [d.price, d.trend])
      .filter((p): p is number => p !== null);
    if (prices.length === 0) return { min: 0, max: 100 };

    const rawMin = Math.min(...prices);
    const rawMax = Math.max(...prices);
    const span = rawMax - rawMin;
    const minSpan = Math.max(Math.abs(rawMax) * 0.02, 1); // avoid collapsed domains
    // Under 5 cents, five ticks would be less than a cent apart and share labels.
    const effectiveSpan = span < 0.05 ? minSpan : span;
    const padding = effectiveSpan * 0.1; // 10% padding

    const min = Math.max(0, rawMin - padding);
    const max = rawMax + padding;

    // Final guard against any domain collapse
    if (max <= min) {
      return { min: Math.max(0, min - minSpan / 2), max: min + minSpan / 2 };
    }

    return { min, max };
  }, [displayData]);

  const yAxis = useMemo(() => {
    const ticks = createYAxisTicks(priceStats.min, priceStats.max);
    const decimals = tickDecimals(ticks);
    const format = (value: number) => formatMoney(value, currency, { decimals });
    return { ticks, format, width: yAxisWidth(ticks.map(format)) };
  }, [priceStats.min, priceStats.max, currency]);

  // Percentages are the same in USD and CAD, so this runs on the USD series.
  //
  // The return is the one the rest of the site shows for the range. When there
  // is none (a product younger than the range, or a hole where it starts), the
  // change since the first price in the range stands in, under its own date.
  // No yearly rate: a range is a year at most, and a year's rate is its return.
  const investorStats = useMemo(() => {
    const { points, fromStart } = dailyRange;
    if (points.length < 2) return null;

    // A return measures up to a current price. Max drawdown describes the
    // series that exists, so it survives without one, the same split the SQL
    // and the product page use.
    const hasEndpoint = !priceWithheld && slicedData[slicedData.length - 1].price !== null;
    const rangeReturn = returns ? returns[range] : getReturnPercent(data, days);
    const since = formatDateOnly(points[0].dateKey);
    const change = !hasEndpoint
      ? null
      : rangeReturn !== null
        ? { label: `${range} return`, percent: rangeReturn }
        : {
            label: `Return since ${since}`,
            percent: percentChange(points[0].price, points[points.length - 1].price),
          };

    const drawdownPercent = (range === "1Y" ? maxDrawdown1Y : null) ?? drawdown?.percent ?? null;
    return {
      change,
      drawdown:
        drawdownPercent === null
          ? null
          : { label: fromStart ? `Max DD ${range}` : `Max DD since ${since}`, percent: -drawdownPercent },
    };
  }, [data, days, range, dailyRange, slicedData, drawdown, returns, maxDrawdown1Y, priceWithheld]);

  const showRelease = releaseDay !== null && chartData.some((point) => point.day === releaseDay);

  // Nothing to plot in this window. Rendering the axes anyway would put a
  // $0-$100 scale on screen for a product that has no price at all, so say so
  // instead — the same treatment PortfolioChartImpl gives an all-null series.
  //
  // Unless there are volume bars: those are real, covered data and this return
  // would discard them to report the absence of a different series. In that
  // case the chart renders as usual and the "No recent prices" badge carries
  // the price story. No active product is in that state today — every one with
  // recent sales also has a fresh price — so this is a guard on the shape of
  // the code rather than a live case.
  if (dataAvailability.hasNoData && !hasVolume) {
    return (
      <div
        className={`w-full flex items-center justify-center text-sm text-slate-500 ${heightClassName ?? ""}`}
        style={heightClassName ? undefined : { height }}
      >
        No prices recorded in this period
      </div>
    );
  }

  return (
    <div className="w-full">
      {/* Chart container with conditional styling */}
      <div className={`w-full ${dataAvailability.isIncomplete ? "opacity-90 border-l-4 border-amber-300 pl-2" : ""}`}>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
          {investorStats?.change && investorStats.change.percent !== null && (
            <span className="rounded-full border border-slate-200 bg-white px-2 py-1">
              {investorStats.change.label}: {formatSignedPercent(investorStats.change.percent)}
            </span>
          )}
          {investorStats?.drawdown && (
            <span
              title="Largest fall from a peak to a later low"
              className="rounded-full border border-slate-200 bg-white px-2 py-1"
            >
              {investorStats.drawdown.label}: {formatSignedPercent(investorStats.drawdown.percent)}
            </span>
          )}
          {/* In the row, not on top of it: it must never cover a figure. */}
          {dataAvailability.isIncomplete && (
            <span className="ml-auto flex items-center gap-2 rounded border border-amber-300 bg-amber-100 px-2 py-1 text-xs text-amber-800 shadow-sm">
              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span className="font-medium">
                {/* hasNoData first: with volume bars present the chart still
                    renders, and "Only 0d of data" would be a confusing way to say
                    the price series is empty. */}
                {dataAvailability.hasNoData || dataAvailability.hasTrailingGap
                  ? "No recent prices"
                  : `Only ${dataAvailability.actualDays}d of data`}
              </span>
            </span>
          )}
        </div>
        <p id={summaryId} className="sr-only">
          {describeValues(
            slicedData.map(({ day }) => ({ date: day })),
            slicedData.map(({ price }) => convertUsd(price, currency, exchangeRate)),
            currency
          )}{" "}
          The dashed line is the average of the latest prices.
          {hasVolume && " The bars show how many were sold."}
        </p>
        <p ref={setLiveRegion} role="status" className="sr-only" />
        <div className={heightClassName} style={heightClassName ? undefined : { height }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={displayData}
              margin={{ top: showRelease ? 25 : 10, right: 10, left: 0, bottom: 0 }}
              aria-label={`Price, last ${days} days`}
              aria-describedby={summaryId}
            >
              <defs>
                <linearGradient id="priceArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.15} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.01} />
                </linearGradient>
              </defs>

              {/* Grid lines */}
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="#e2e8f0"
                strokeOpacity={0.5}
                vertical={false}
              />

              {/* X-Axis with date labels */}
              <XAxis
                dataKey="day"
                tickFormatter={(day: string) => formatMonthDay(day)}
                tick={{ fill: "#64748b", fontSize: 11 }}
                tickLine={{ stroke: "#cbd5e1" }}
                axisLine={{ stroke: "#cbd5e1" }}
                interval="preserveStartEnd"
                minTickGap={30}
              />

              {/* Y-Axis with price labels */}
              <YAxis
                domain={[priceStats.min, priceStats.max]}
                ticks={yAxis.ticks}
                tick={{ fill: "#64748b", fontSize: 11 }}
                tickLine={{ stroke: "#cbd5e1" }}
                axisLine={{ stroke: "#cbd5e1" }}
                tickFormatter={yAxis.format}
                width={yAxis.width}
              />

              {/* Hidden right-hand axis keeps volume bars in the bottom
                  quarter of the plot (max scaled 4x, minimum 4). */}
              {hasVolume && (
                <YAxis
                  yAxisId="volume"
                  orientation="right"
                  hide
                  domain={[0, (dataMax: number) => Math.max(dataMax * 4, 4)]}
                />
              )}

              {/* Enhanced Tooltip with crosshair */}
              <Tooltip
                // A day without a price is read out as one.
                filterNull={false}
                content={<PriceTooltip currency={currency} hasVolume={hasVolume} announceIn={liveRegion} />}
                cursor={{
                  stroke: "#3b82f6",
                  strokeWidth: 1,
                  strokeDasharray: "5 5",
                }}
              />

              {/* Release Date Reference Line */}
              {showRelease && (
                <ReferenceLine
                  x={releaseDay}
                  stroke="#ef4444"
                  strokeWidth={2}
                  strokeDasharray="3 3"
                  label={{
                    value: "Release Date",
                    position: "top",
                    fill: "#ef4444",
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                />
              )}

              {/* Sales-volume bars, rendered before the Area/Line so they sit behind */}
              {hasVolume && (
                <Bar
                  yAxisId="volume"
                  dataKey="volume"
                  fill="#94a3b8"
                  fillOpacity={0.5}
                  isAnimationActive={false}
                />
              )}

              {/* Subtle area fill */}
              <Area
                type="monotone"
                dataKey="price"
                stroke="none"
                fillOpacity={1}
                fill="url(#priceArea)"
                connectNulls={false}
              />

              {/* Bold line on top with markers */}
              <Line
                type="monotone"
                dataKey="price"
                stroke="#3b82f6"
                strokeWidth={2.5}
                dot={range === "7D" ? <PriceDot /> : false}
                activeDot={{ r: 5, fill: "#3b82f6", stroke: "#fff", strokeWidth: 2 }}
                connectNulls={false}
              />

              <Line
                type="monotone"
                dataKey="trend"
                stroke="#f59e0b"
                strokeWidth={2}
                strokeDasharray="4 3"
                dot={false}
                activeDot={false}
                connectNulls={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
});

export default PriceChart;
