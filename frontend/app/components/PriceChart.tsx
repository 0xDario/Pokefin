"use client";

import React, { useMemo, memo } from "react";
import { resolvePrice } from "../lib/priceGuard";
import { useCurrency } from "../context/CurrencyContext";
import { convertUsd, type Currency } from "../lib/currency";
import { formatMoney, formatMonthDay, parseRecordedAt } from "../lib/format";
import {
  DAY_MS,
  cagrPercent,
  dateKeyUtcMs,
  maxDrawdownPercent,
  percentChange,
  releaseDateUtcMs,
} from "../lib/marketMath";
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
import type { SalesHistoryEntry } from "./ProductPrices/types";
import type { ChartTooltipProps } from "./charts/tooltipProps";

type PriceHistoryEntry = {
  usd_price: number;
  recorded_at: string;
};

type ChartPoint = {
  date: string;
  price: number | null;
  timestamp: string;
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
}: ChartTooltipProps & { currency: Currency; hasVolume: boolean }) {
  if (!active || !payload || !payload.length) return null;

  // With volume bars enabled the payload gains a "volume" entry, so find
  // the price entry explicitly instead of relying on payload order.
  const priceEntry = payload.find((entry) => entry.dataKey === "price");
  if (!priceEntry || typeof priceEntry.value !== "number") return null;

  const point = (priceEntry.payload ?? {}) as { volume?: unknown; volumeIsWeekly?: boolean };
  const showVolume = hasVolume && typeof point.volume === "number";

  return (
    <div className="bg-slate-900 text-white px-4 py-3 rounded-lg shadow-xl border-2 border-blue-500">
      <p className="text-xs font-semibold text-slate-300 mb-1">{label}</p>
      <p className="text-lg font-bold">
        <span className="text-blue-400">{formatMoney(priceEntry.value, currency)}</span>
        {currency === "CAD" && (
          <span className="text-xs text-slate-400 ml-1">at today&apos;s rate</span>
        )}
      </p>
      {showVolume && (
        <p className="text-xs text-slate-300 mt-1 tabular-nums">
          {point.volume as number} sold{point.volumeIsWeekly ? " (week)" : ""}
        </p>
      )}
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
}: {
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
}) {
  const { currency, exchangeRate } = useCurrency();

  // Everything from here to chartDataWithTrend is in USD and does not depend on
  // the currency, so a USD/CAD toggle does not parse and bucket the history
  // again (F073). displayData applies the rate once.
  const groupedDaily = useMemo(() => {
    // Group by LOCAL date, keeping the first entry for each date.
    // Convert UTC timestamps to the browser's local timezone so the chart
    // reflects the user's calendar (e.g., Eastern time sees "Feb 4" data
    // even if the UTC timestamp is "2026-02-05T01:00:00").
    const map = new Map<string, PriceHistoryEntry>();
    for (const entry of data) {
      // recorded_at is a UTC instant, usually without an offset. The bucket
      // below is deliberately the viewer's LOCAL date (see comment above).
      const dateObj = parseRecordedAt(entry.recorded_at);
      if (Number.isNaN(dateObj.getTime())) continue;

      // Format as local YYYY-MM-DD
      const yyyy = dateObj.getFullYear();
      const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
      const dd = String(dateObj.getDate()).padStart(2, "0");
      const localDate = `${yyyy}-${mm}-${dd}`;

      if (!map.has(localDate)) {
        map.set(localDate, entry);
      }
    }

    // Convert to array and sort by date in ascending order (oldest to newest for chart display)
    const result: Array<{ date: string; price: number | null; timestamp: string; recordedAt?: string }> = Array.from(map.entries())
      .map(([dateStr]) => {
        const entry = map.get(dateStr)!;
        const displayDate = formatMonthDay(dateStr);
        return {
          date: displayDate,
          price: entry.usd_price,
          timestamp: dateStr,
          // The raw value, kept because `timestamp` above is a LOCAL date key.
          // Freshness is a UTC-date question, and judging it from the local
          // bucket shifts it by a day for anyone west of UTC.
          recordedAt: entry.recorded_at,
        };
      })
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp)); // Sort by date ascending

    return result;
  }, [data]);

  const slicedData = useMemo(() => {
    const daysNeeded = range === "7D" ? 7 : range === "1M" ? 30 : range === "3M" ? 90 : range === "6M" ? 180 : 365;

    // Anchor the date range to today's LOCAL date so all products share
    // the exact same start/end dates for a given timeframe.
    const today = new Date();
    // Captured once so every day in the loop clamps against the same instant.
    const nowMs = today.getTime();
    const endDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - daysNeeded + 1); // inclusive range: startDate..endDate = daysNeeded days

    const toKey = (d: Date) => {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}`;
    };

    const startKey = toKey(startDate);
    const endKey = toKey(endDate);

    // Build a lookup of actual data points within the range
    const dataByDate = new Map<
      string,
      { date: string; price: number | null; timestamp: string; recordedAt?: string }
    >();
    for (const entry of groupedDaily) {
      if (entry.timestamp >= startKey && entry.timestamp <= endKey) {
        dataByDate.set(entry.timestamp, entry);
      }
    }

    // Build the full date range:
    // - Before first data point: insert null (no line drawn)
    // - Between/after data points: forward-fill the last known price
    //   so the line extends smoothly to the end of the range
    const result: Array<{ date: string; price: number | null; timestamp: string; recordedAt?: string }> = [];
    let lastKnownPrice: number | null = null;
    let lastRecordedAt: string | null = null;
    const cursor = new Date(startDate);
    while (cursor <= endDate) {
      const key = toKey(cursor);
      const displayDate = formatMonthDay(key);
      const existing = dataByDate.get(key);

      // Expiry is asked of isPriceFresh, the same helper the price itself is
      // judged by, rather than counted in chart rows — a row counter works in
      // LOCAL buckets and expires a day early west of UTC.
      //
      // The reference is the last instant of this chart day, clamped to now.
      // Rows bucket by local date and isPriceFresh reads UTC dates, and for
      // part of every day those two calendars name different days: neither the
      // cursor instant nor its calendar fields rebuilt as UTC agrees with the
      // card at all hours — each is right for roughly half of them, in
      // opposite halves. Clamping makes the FINAL chart day resolve to `now`,
      // which is exactly what the card passes, so the two agree at the
      // boundary in every timezone at every hour. Earlier days resolve to the
      // end of their own local day, which is a real instant and monotonic.
      const referenceDate = new Date(
        Math.min(cursor.getTime() + 24 * 60 * 60 * 1000 - 1, nowMs)
      );

      if (existing) {
        lastKnownPrice = existing.price;
        lastRecordedAt = existing.recordedAt ?? null;
        result.push(existing);
      } else if (
        resolvePrice(
          lastKnownPrice,
          { kind: "timestamp", recordedAt: lastRecordedAt },
          referenceDate
        ).hasCurrentPrice
      ) {
        // Forward-fill across short gaps only. Single missed scrapes are
        // routine and a continuous line is the honest read of them, but the
        // fill expires at the same tolerance the price guard uses: past it
        // the line stops rather than drawing a flat, hoverable price for
        // days on which nothing was recorded and nobody can buy.
        result.push({ date: displayDate, price: lastKnownPrice, timestamp: key });
      } else {
        // Before any data exists, or past the fill's expiry: null (no line)
        result.push({ date: displayDate, price: null, timestamp: key });
      }
      cursor.setDate(cursor.getDate() + 1);
    }

    return result;
  }, [range, groupedDaily]);

  // Opt-in sales-volume series. Only computed when the salesHistory prop is
  // provided; without it the chart renders exactly as before.
  const volumeSeries = useMemo(() => {
    if (!salesHistory || salesHistory.length === 0) return null;
    return buildVolumeSeries(salesHistory, range);
  }, [salesHistory, range]);

  // buildVolumeSeries trims to the last covered bucket and returns an empty
  // array when nothing in the window has data, so an empty series must render
  // exactly like the no-volume path rather than as a row of zero bars.
  const hasVolume = volumeSeries !== null && volumeSeries.length > 0;

  // Merge volume into the same local-date calendar the chart iterates.
  // Volume is never forward-filled. Dates the series doesn't cover (it is
  // trimmed at the last collected bucket) get `undefined`, not 0, so no bar is
  // drawn there — a 0 bar would claim "nothing sold" where we simply have no
  // data. Genuine no-sales days inside the collected range are already 0 in
  // the series itself.
  const slicedDataWithVolume = useMemo<ChartPoint[]>(() => {
    if (!volumeSeries || volumeSeries.length === 0) {
      return slicedData.map((point) => ({ ...point, trend: null }));
    }

    const volumeByDate = new Map(volumeSeries.map((point) => [point.date, point]));
    const isWeeklySeries = volumeSeries.some((point) => point.isWeekly);

    return slicedData.map((point) => {
      const volumePoint = volumeByDate.get(point.timestamp);
      return {
        ...point,
        trend: null,
        volume: volumePoint ? volumePoint.volume : undefined,
        volumeIsWeekly: volumePoint ? volumePoint.isWeekly : isWeeklySeries,
      };
    });
  }, [slicedData, volumeSeries]);

  // Downsample data for longer ranges to reduce jaggedness
  const chartData = useMemo<ChartPoint[]>(() => {
    if (range === "7D" || range === "1M") {
      return slicedDataWithVolume;
    }

    // For longer ranges, we smooth the data
    const step = range === "3M" ? 2 : range === "6M" ? 3 : 7; // 7 days for 1Y

    if (!hasVolume) {
      return slicedDataWithVolume.filter(
        (_, index) => index % step === 0 || index === slicedDataWithVolume.length - 1
      );
    }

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
      const retained =
        index % step === 0 || index === slicedDataWithVolume.length - 1;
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
  }, [slicedDataWithVolume, range, hasVolume]);

  const chartDataWithTrend = useMemo<ChartPoint[]>(() => {
    const lookback = range === "7D" ? 3 : range === "1M" ? 5 : range === "3M" ? 10 : 14;
    const window: number[] = [];

    return chartData.map((point) => {
      if (point.price === null) {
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
    const daysNeeded = range === "7D" ? 7 : range === "1M" ? 30 : range === "3M" ? 90 : range === "6M" ? 180 : 365;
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
    const daysCovered =
      firstDataIndex >= 0 ? lastDataIndex - firstDataIndex + 1 : 0;

    return {
      isIncomplete: hasNoData || hasLeadingGap || hasTrailingGap,
      hasNoData,
      hasTrailingGap,
      actualDays: daysCovered,
      requestedDays: daysNeeded,
      percentComplete: Math.round((daysCovered / daysNeeded) * 100),
    };
  }, [range, slicedData]);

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

  // The chips describe the CHARTED series (the downsampled 3M/6M/1Y points),
  // not the daily history: range ROI, range CAGR and range max drawdown.
  // Computing them from daily points would change the numbers shown, because
  // daily data catches troughs the downsampled series skips. Percentages are
  // the same in USD and CAD, so this runs on the USD series and a currency
  // toggle does not recompute it.
  const investorStats = useMemo(() => {
    const priced = chartDataWithTrend.filter(
      (point): point is ChartPoint & { price: number } => point.price !== null
    );

    if (priced.length < 2) {
      return { returnPct: null, cagr: null, maxDrawdown: null };
    }

    // ROI and CAGR measure from a start point TO an endpoint, so a range whose
    // tail expired has no endpoint to measure to: filtering the nulls out would
    // silently promote the last stale reading into that role. Max drawdown
    // describes the series that exists, so it survives, the same split the
    // SQL and the product page use.
    const endpointExpired =
      chartDataWithTrend[chartDataWithTrend.length - 1].price === null;

    const first = priced[0];
    const last = priced[priced.length - 1];

    return {
      returnPct: endpointExpired ? null : percentChange(first.price, last.price),
      cagr: endpointExpired
        ? null
        : cagrPercent(
            first.price,
            last.price,
            dateKeyUtcMs(first.timestamp),
            dateKeyUtcMs(last.timestamp)
          ),
      maxDrawdown: maxDrawdownPercent(priced.map((point) => point.price)),
    };
  }, [chartDataWithTrend]);

  // Check if release date is within the visible chart range
  const releaseDateInfo = useMemo(() => {
    if (!releaseDate || chartDataWithTrend.length === 0) return null;

    const releaseKey = releaseDate.split("T")[0].split(" ")[0];
    const releaseMs = releaseDateUtcMs(releaseDate);
    const rangeStartMs = dateKeyUtcMs(chartDataWithTrend[0].timestamp);
    const rangeEndMs = dateKeyUtcMs(
      chartDataWithTrend[chartDataWithTrend.length - 1].timestamp
    );

    if (releaseMs === null || rangeStartMs === null || rangeEndMs === null) {
      return null;
    }

    if (rangeEndMs - releaseMs > 365 * DAY_MS) {
      return null;
    }

    if (releaseMs < rangeStartMs || releaseMs > rangeEndMs) {
      return null;
    }

    const match = chartDataWithTrend.find((d) => d.timestamp === releaseKey);

    return match ? match.date : null;
  }, [releaseDate, chartDataWithTrend]);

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
          {investorStats.returnPct !== null && (
            <span
              title={`Change over the charted ${range} range`}
              className="rounded-full border border-slate-200 bg-white px-2 py-1"
            >
              ROI: {investorStats.returnPct > 0 ? "+" : ""}
              {investorStats.returnPct.toFixed(2)}%
            </span>
          )}
          {investorStats.cagr !== null && (
            <span
              title={`Annualised growth over the charted ${range} range`}
              className="rounded-full border border-slate-200 bg-white px-2 py-1"
            >
              CAGR: {investorStats.cagr > 0 ? "+" : ""}
              {investorStats.cagr.toFixed(2)}%
            </span>
          )}
          {investorStats.maxDrawdown !== null && (
            <span
              title={`Largest peak-to-trough drop in the charted ${range} range`}
              className="rounded-full border border-slate-200 bg-white px-2 py-1"
            >
              Max DD: -{investorStats.maxDrawdown.toFixed(2)}%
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
        <div className={heightClassName} style={heightClassName ? undefined : { height }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={displayData} margin={{ top: releaseDateInfo ? 25 : 10, right: 10, left: 0, bottom: 0 }}>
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
                dataKey="date"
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
                content={<PriceTooltip currency={currency} hasVolume={hasVolume} />}
                cursor={{
                  stroke: "#3b82f6",
                  strokeWidth: 1,
                  strokeDasharray: "5 5",
                }}
              />

              {/* Release Date Reference Line */}
              {releaseDateInfo && (
                <ReferenceLine
                  x={releaseDateInfo}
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
