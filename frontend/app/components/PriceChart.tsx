"use client";

import React, { useId, useMemo, useState, memo } from "react";
import { createPortal } from "react-dom";
import { useCurrency } from "../context/CurrencyContext";
import { convertUsd, type Currency } from "../lib/currency";
import {
  formatDateOnly,
  formatInteger,
  formatLocalTimestamp,
  formatMoney,
  formatMonthDay,
  formatMonthYear,
  formatSignedPercent,
  parseRecordedAt,
} from "../lib/format";
import {
  DAY_MS,
  RETURN_WINDOW_DAYS,
  dateKeyUtcMs,
  findMaxDrawdown,
  getReturnPercent,
  percentChange,
  rangePoints,
  recordedDayKey,
  toDailyPoints,
} from "../lib/marketMath";
import { PRICE_STALENESS_TOLERANCE_DAYS, isPriceFresh, utcMidnightMs } from "../lib/marketPulse";
import { localDateKey, maxPurchaseDateKey } from "../lib/validation";
import {
  ResponsiveContainer,
  Area,
  Bar,
  Rectangle,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Line,
  ComposedChart,
  ReferenceLine,
  type BarShapeProps,
} from "recharts";
import { buildVolumeSeries, type VolumeSeriesPoint } from "../lib/marketData";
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
  /** The day the visitor is told: see nameDay. */
  name: string;
  price: number | null;
  trend: number | null;
  /** The day the price is from, when none was recorded on this one. */
  carriedFrom?: string;
  /** When the newest price was recorded. Only on its own day. */
  recordedAt?: string;
  hasDot?: boolean;
  volume?: number;
  volumeIsWeekly?: boolean;
  volumeUnfinished?: VolumeSeriesPoint["unfinished"];
};

/**
 * The round amounts between min and max, 1, 2, 2.5 or 5 times a power of ten
 * apart: at least four of them, unless they would be less than a cent apart.
 */
function createYAxisTicks(min: number, max: number): number[] {
  // In cents, so that every step and every tick is a whole number.
  const [low, high] = [min * 100, max * 100];
  for (let magnitude = 10 ** Math.ceil(Math.log10(high - low)); ; magnitude /= 10) {
    for (const step of [5, 2.5, 2, 1].map((factor) => factor * magnitude)) {
      if (!Number.isInteger(step)) continue;
      const ticks: number[] = [];
      for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick / 100);
      if (ticks.length >= 4 || step === 1) return ticks;
    }
  }
}

/** Cents when the ticks need them, whole dollars otherwise. */
function tickDecimals(ticks: number[]): 0 | 2 {
  return ticks.every(Number.isInteger) ? 0 : 2;
}

// The tick line and its gap, then up to 6.6 px a character at font size 11.
function yAxisWidth(labels: string[]): number {
  const longest = Math.max(0, ...labels.map((label) => label.length));
  return Math.max(56, Math.ceil(9 + longest * 6.6));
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

  const point = (priceEntry.payload ?? {}) as Partial<ChartPoint>;
  const day = point.recordedAt
    ? formatLocalTimestamp(point.recordedAt)
    : formatDateOnly(point.name ?? String(label), String(label));
  const price = typeof priceEntry.value === "number" ? formatMoney(priceEntry.value, currency) : null;
  const from = price && point.carriedFrom ? `last price, from ${formatMonthDay(point.carriedFrom)}` : null;
  const sales = hasVolume && typeof point.volume === "number" ? describeSales(point.volume, point) : null;

  const announcement =
    announceIn &&
    createPortal(<span>{`${day}: ${[price ?? "no price", from, sales].filter(Boolean).join(", ")}`}</span>, announceIn);
  if (!price && !sales) return announcement;

  return (
    <div translate="yes" className="bg-slate-900 text-white px-3 py-2 rounded-lg shadow-xl border-2 border-blue-500">
      {announcement}
      <p className="text-xs font-semibold text-slate-300">{day}</p>
      {price ? (
        <p className="font-bold">
          <span translate="no" className="text-blue-400">{price}</span>
          {currency === "CAD" && (
            <span className="block text-xs font-normal text-slate-400">at today&apos;s rate</span>
          )}
        </p>
      ) : (
        <p className="text-sm">No price</p>
      )}
      {from && <p className="text-xs text-slate-300">{from}</p>}
      {sales && <p className="text-xs text-slate-300 mt-1 tabular-nums">{sales}</p>}
    </div>
  );
}

function describeSales(
  volume: number,
  { volumeIsWeekly, volumeUnfinished }: Pick<ChartPoint, "volumeIsWeekly" | "volumeUnfinished">
): string {
  const period =
    volumeUnfinished === "running"
      ? ` so far ${volumeIsWeekly ? "this week" : "today"}`
      : volumeUnfinished === "checked"
        ? " so far when last checked"
        : volumeUnfinished === "past"
          ? ` in part of that ${volumeIsWeekly ? "week" : "day"}`
          : volumeIsWeekly
            ? " (week)"
            : "";
  return `${formatInteger(volume)} sold${period}`;
}

export function PriceDot({
  cx,
  cy,
  payload,
}: {
  cx?: number;
  cy?: number;
  payload?: Pick<ChartPoint, "hasDot">;
}) {
  if (!payload?.hasDot) return null;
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

/** Lighter while the day or week it stands for was not over. */
export function SalesBar(props: BarShapeProps) {
  const { volumeUnfinished } = props.payload as Partial<ChartPoint>;
  return <Rectangle {...props} fillOpacity={volumeUnfinished ? 0.25 : 0.5} />;
}

/** What is what in the plot. Screen readers get it in the summary of the chart. */
function ChartKey({ average, hasVolume }: { average: string; hasVolume: boolean }) {
  const line = (stroke: string, dash?: string) => (
    <svg width="16" height="4" className="shrink-0">
      <line x1="0" y1="2" x2="16" y2="2" stroke={stroke} strokeWidth="2.5" strokeDasharray={dash} />
    </svg>
  );
  return (
    <div aria-hidden="true" className="mb-2 flex flex-wrap gap-x-4 text-[11px] text-slate-600">
      <span className="flex items-center gap-1.5">{line("#3b82f6")}Price</span>
      <span className="flex items-center gap-1.5">{line("#f59e0b", "4 2")}<span>{average}</span></span>
      {hasVolume && (
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 bg-slate-400/50 forced-color-adjust-none" />
          Units sold
        </span>
      )}
    </div>
  );
}

type DayPrice = Pick<ChartPoint, "day" | "price" | "carriedFrom">;

/**
 * One entry per UTC day, from `days` days ago to `lastDay`. A day between two
 * recorded prices shows the one before it, marked as carried, as long as that
 * would still count as current. The line ends at the newest recorded price:
 * nobody has read one since.
 */
function fillDays(
  points: ReturnType<typeof rangePoints>["points"],
  days: number,
  now: Date,
  lastDay: string
): DayPrice[] {
  const startMs = utcMidnightMs(now) - days * DAY_MS;
  const startDay = new Date(startMs).toISOString().slice(0, 10);
  const endMs = dateKeyUtcMs(lastDay)!;
  const priceByDay = new Map(points.map((point) => [point.dateKey, point.price]));
  const newestDay = points.at(-1)?.dateKey ?? "";

  // The price a return starts from can be a few days older than the range.
  const before = points.findLast(({ dateKey }) => dateKey < startDay);
  let last = before ? { ms: dateKeyUtcMs(before.dateKey)!, day: before.dateKey, price: before.price } : null;

  const result: DayPrice[] = [];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const day = new Date(ms).toISOString().slice(0, 10);
    const price = priceByDay.get(day);
    if (price !== undefined) last = { ms, day, price };
    const isShown =
      last !== null && day <= newestDay && ms - last.ms <= PRICE_STALENESS_TOLERANCE_DAYS * DAY_MS;
    if (!isShown) result.push({ day, price: null });
    else if (last!.day === day) result.push({ day, price: last!.price });
    else result.push({ day, price: last!.price, carriedFrom: last!.day });
  }
  return result;
}

/** Longer ranges draw one point per this many days. */
const POINT_EVERY_DAYS = { "7D": 1, "1M": 1, "3M": 2, "6M": 3, "1Y": 7 } as const;

/** The dashed line: the average of the prices of this many days up to each one. */
const AVERAGE = {
  "7D": { days: 3, name: "3-day average" },
  "1M": { days: 5, name: "5-day average" },
  "3M": { days: 20, name: "20-day average" },
  "6M": { days: 42, name: "6-week average" },
  "1Y": { days: 98, name: "14-week average" },
} as const;

/**
 * The average also counts the days before the range, so the price scale makes
 * room for it, up to this many times what the prices span. That leaves the price
 * line a third of the height. When the average needs more, for which one wrong
 * price is enough, the prices alone decide, and it is cut off at the edge.
 */
const MAX_STRETCH_FOR_AVERAGE = 2.5;

/** Its name when there never were that many days: each point averages all the prices up to it. */
const AVERAGE_SO_FAR = "Average so far";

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
   * measuring again, because its history can be older than they are. (Never
   * newer: see historyUpToPrice.) Left out, it measures them itself by the same
   * rules.
   */
  returns?: ProductReturnMetrics | null;
  maxDrawdown1Y?: number | null;
  /** The site shows no current price, so a change up to "now" is withheld too. */
  priceWithheld?: boolean;
}) {
  const { currency, exchangeRate } = useCurrency();
  const summaryId = useId();
  const [liveRegion, setLiveRegion] = useState<HTMLElement | null>(null);
  const [isNarrow, setIsNarrow] = useState(false);

  const days = RETURN_WINDOW_DAYS[range];

  // Everything from here to chartData is in USD and does not depend on the
  // currency, so a USD/CAD toggle does not parse and bucket the history again
  // (F073). displayData applies the rate once.

  const { now, dailyPoints, dailyRange, newestDay, recordedAt } = useMemo(() => {
    const now = new Date();
    const dailyPoints = toDailyPoints(data);
    const dailyRange = rangePoints(dailyPoints, days, now);
    const newestDay = dailyRange.points.at(-1)?.dateKey ?? "";
    const recordedAt = data.find((entry) => recordedDayKey(entry.recorded_at) === newestDay)?.recorded_at;
    return { now, dailyPoints, dailyRange, newestDay, recordedAt };
  }, [data, days]);

  // Opt-in sales-volume series. Only computed when the salesHistory prop is
  // provided; without it the chart renders exactly as before.
  const volumeSeries = useMemo(() => {
    if (!salesHistory || salesHistory.length === 0) return null;
    return buildVolumeSeries(salesHistory, range, now, recordedAt);
  }, [salesHistory, range, now, recordedAt]);

  // An empty series (nothing in the window has a figure) must render exactly
  // like the no-volume path rather than as a row of zero bars.
  const hasVolume = volumeSeries !== null && volumeSeries.length > 0;
  const lastSales = volumeSeries?.at(-1);

  const isStale = !isPriceFresh(recordedAt, now);
  const { slicedData, averageName } = useMemo(() => {
    // Prices are filed under their UTC day, which in the evening in Canada is
    // tomorrow. So the newest price goes by the visitor's own day, and no name
    // is later than today. The chart is never drawn on the server (LazyChart),
    // so the visitor's clock can decide.
    const today = localDateKey(now);
    const nameDay = (day: string) => {
      const name = day === newestDay ? localDateKey(parseRecordedAt(recordedAt)) : day;
      return name > today ? today : name;
    };

    // Up to the visitor's today, or to a figure of the UTC day after it.
    const lastDay = [maxPurchaseDateKey(now), newestDay, lastSales?.date ?? ""].sort().at(-1)!;
    const { days: averageOver, name } = AVERAGE[range];
    let isFullAverage = false;
    const window: number[] = [];
    const averageUpTo = (price: number | null) => {
      // Across a gap it would draw a move nobody recorded.
      if (price === null) window.length = 0;
      else window.push(price);
      if (window.length > averageOver) window.shift();
      return window.length > 0 ? window.reduce((sum, value) => sum + value, 0) / window.length : null;
    };
    // The first points average the days before the range, as far as they are here.
    const dayBefore = new Date(utcMidnightMs(now) - (days + 1) * DAY_MS).toISOString().slice(0, 10);
    for (const { price } of fillDays(dailyPoints, days + averageOver - 1, now, dayBefore)) averageUpTo(price);

    const slicedData = fillDays(dailyRange.points, days, now, lastDay).map((point): ChartPoint => {
      const trend = averageUpTo(point.price);
      isFullAverage ||= window.length === averageOver;
      return {
        ...point,
        name: nameDay(point.day),
        trend,
        recordedAt: point.day === newestDay ? recordedAt : undefined,
      };
    });
    return { slicedData, averageName: isFullAverage ? name : AVERAGE_SO_FAR };
  }, [now, dailyPoints, dailyRange, days, range, newestDay, recordedAt, lastSales]);

  // Merge volume into the calendar the chart iterates.
  // Volume is never forward-filled. Dates without a figure get `undefined`,
  // not 0, so there is no bar and no "0 sold" where we simply have no data.
  // Days on which nothing sold are 0 in the series itself.
  const slicedDataWithVolume = useMemo<ChartPoint[]>(() => {
    if (!volumeSeries || volumeSeries.length === 0) return slicedData;

    const volumeByDate = new Map(volumeSeries.map((point) => [point.date, point]));
    return slicedData.map((point) => {
      const sold = volumeByDate.get(point.day);
      return sold
        ? { ...point, volume: sold.volume, volumeIsWeekly: sold.isWeekly, volumeUnfinished: sold.unfinished }
        : point;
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
    // refers to: the first and the newest price, the ends of the largest fall,
    // the highest and lowest price, the release. Those never replace a regular
    // point: two kept points further apart than a week would put two weeks of
    // sales in one bar.
    const prices = slicedDataWithVolume.flatMap(({ price }) => (price === null ? [] : [price]));
    const highest = Math.max(...prices);
    const lowest = Math.min(...prices);
    const marked = new Set([
      slicedDataWithVolume.find(({ price }) => price !== null)?.day,
      newestDay,
      slicedDataWithVolume.find(({ price }) => price === highest)?.day,
      slicedDataWithVolume.find(({ price }) => price === lowest)?.day,
      drawdown?.peakDay,
      drawdown?.troughDay,
      releaseDay,
    ]);
    // An empty day at the end would look as wide as a whole step, so the chart
    // ends with its last figure, unless that is a step or more ago.
    const today = slicedDataWithVolume.length - 1;
    const lastFigure = slicedDataWithVolume.findLastIndex(
      ({ price, volume }) => price !== null || volume !== undefined
    );
    const last = today - lastFigure < step ? lastFigure : today;
    const calendar = slicedDataWithVolume.slice(0, last + 1);
    const isKept = ({ day }: ChartPoint, index: number) =>
      index % step === 0 || index === last || marked.has(day);

    if (!hasVolume) return calendar.filter(isKept);

    // With volume present, skipped points must roll their volume into the
    // next retained point so no sold units are ever dropped.
    const result: ChartPoint[] = [];
    // Uncovered dates have no volume, which must stay undefined rather than
    // collapsing to a 0 bar.
    let carried: Pick<ChartPoint, "volume" | "volumeIsWeekly" | "volumeUnfinished"> = {};
    calendar.forEach((point, index) => {
      if (point.volume !== undefined) {
        carried = {
          volume: point.volume + (carried.volume ?? 0),
          volumeIsWeekly: point.volumeIsWeekly,
          volumeUnfinished: point.volumeUnfinished,
        };
      }
      if (!isKept(point, index)) return;
      result.push({ ...point, ...carried });
      carried = {};
    });

    return result;
  }, [slicedDataWithVolume, range, hasVolume, newestDay, drawdown, releaseDay]);

  // The only currency-dependent step. Linear, so converting the finished USD
  // series equals converting every input row, and costs one pass.
  const displayData = useMemo<ChartPoint[]>(
    () =>
      chartData.map((point, i) => ({
        ...point,
        price: convertUsd(point.price, currency, exchangeRate),
        trend: convertUsd(point.trend, currency, exchangeRate),
        // On 7D each recorded price, elsewhere only one the line cannot show:
        // it needs two points.
        hasDot:
          point.price !== null &&
          !point.carriedFrom &&
          (range === "7D" || (chartData[i - 1]?.price == null && chartData[i + 1]?.price == null)),
      })),
    [chartData, range, currency, exchangeRate]
  );

  // The newest price can have the same name as the day before it: named once.
  // A year ends on the date it started on, so its names have the year. A narrow
  // chart has no room for the day as well; its labels are over a month apart.
  const axisNames = useMemo(() => {
    const nameOf = range !== "1Y" ? formatMonthDay : isNarrow ? formatMonthYear : formatDateOnly;
    return new Map(chartData.map(({ day, name }, i) => [day, name === chartData[i + 1]?.name ? "" : nameOf(name)]));
  }, [chartData, range, isNarrow]);

  // Show "Only Xd of data" badge only for newly released products whose data
  // starts partway through the visible range (i.e., the first entry is null).
  const dataAvailability = useMemo(() => {
    const firstDataIndex = slicedData.findIndex(d => d.price !== null);
    // Nothing usable anywhere in the window: a short range on a product whose
    // last reading predates it.
    const hasNoData = firstDataIndex === -1;
    const hasLeadingGap = firstDataIndex > 0;
    const lastDataIndex = slicedData.findLastIndex(d => d.price !== null);
    // Days from the first to the last, as "days since release" counts them.
    const daysCovered = Math.max(1, lastDataIndex - firstDataIndex);

    return {
      isIncomplete: hasNoData || hasLeadingGap || isStale,
      hasNoData,
      actualDays: daysCovered,
    };
  }, [slicedData, isStale]);

  // Calculate min and max for better Y-axis domain
  const priceStats = useMemo(() => {
    const prices = displayData.flatMap(({ price }) => (price === null ? [] : [price]));
    if (prices.length === 0) return null;

    const withAverage = [...prices, ...displayData.flatMap(({ trend }) => (trend === null ? [] : [trend]))];
    const spanOf = (values: number[]) => Math.max(...values) - Math.min(...values);
    const shown = spanOf(withAverage) <= spanOf(prices) * MAX_STRETCH_FOR_AVERAGE ? withAverage : prices;
    const rawMin = Math.min(...shown);
    const rawMax = Math.max(...shown);
    const span = rawMax - rawMin;
    const minSpan = Math.max(Math.abs(rawMax) * 0.02, 1); // avoid collapsed domains
    // Under 5 cents there is no room for four ticks a cent apart.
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
    // Only sales in this range: a price scale would be made up.
    if (!priceStats) return { domain: [0, 1], ticks: [], format: String, width: 0 };
    const ticks = createYAxisTicks(priceStats.min, priceStats.max);
    const decimals = tickDecimals(ticks);
    const format = (value: number) => formatMoney(value, currency, { decimals });
    return {
      domain: [priceStats.min, priceStats.max],
      ticks,
      format,
      width: yAxisWidth(ticks.map(format)),
    };
  }, [priceStats, currency]);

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
    const hasEndpoint = !priceWithheld && !isStale;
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
  }, [data, days, range, dailyRange, isStale, drawdown, returns, maxDrawdown1Y, priceWithheld]);

  const releaseIndex = releaseDay === null ? -1 : chartData.findIndex((point) => point.day === releaseDay);
  const showRelease = releaseIndex !== -1;
  // Near the right edge the centred label would be cut off, so it ends at the line.
  const releaseAnchor = releaseIndex > (chartData.length - 1) * 0.85 ? "end" : "middle";

  // Nothing to plot in this window, so say so instead of drawing empty axes, as
  // PortfolioChartImpl does for an all-null series. Unless there are volume
  // bars: those are real. The chart then has no price axis, and the "No recent
  // prices" badge says why.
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
              {`${investorStats.change.label}: ${formatSignedPercent(investorStats.change.percent)}`}
            </span>
          )}
          {investorStats?.drawdown && (
            <span
              title="Largest fall from a peak to a later low"
              className="rounded-full border border-slate-200 bg-white px-2 py-1"
            >
              {`${investorStats.drawdown.label}: ${formatSignedPercent(investorStats.drawdown.percent)}`}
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
                {dataAvailability.hasNoData || isStale
                  ? "No recent prices"
                  : `Only ${dataAvailability.actualDays}d of data`}
              </span>
            </span>
          )}
        </div>
        <ChartKey average={averageName} hasVolume={hasVolume} />
        <p id={summaryId} className="sr-only">
          {[
            describeValues(
              slicedData.map(({ name, carriedFrom }) => ({ date: carriedFrom ?? name })),
              slicedData.map(({ price }) => convertUsd(price, currency, exchangeRate)),
              currency
            ),
            `The dashed line is the ${averageName.toLowerCase()}.`,
            hasVolume && `The bars show the units sold each ${lastSales?.isWeekly ? "week" : "day"}.`,
            lastSales?.unfinished &&
              `The last bar: ${describeSales(lastSales.volume, {
                volumeIsWeekly: lastSales.isWeekly,
                volumeUnfinished: lastSales.unfinished,
              })}.`,
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
        <p ref={setLiveRegion} role="status" className="sr-only" />
        {/* The browser's translation puts HTML elements into the labels, which an
            SVG does not draw. The tooltip is HTML and allows it again. */}
        <div translate="no" className={heightClassName} style={heightClassName ? undefined : { height }}>
          <ResponsiveContainer width="100%" height="100%" onResize={(width) => setIsNarrow(width < 640)}>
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
                tickFormatter={(day: string) => axisNames.get(day) ?? ""}
                tick={{ fill: "#64748b", fontSize: 11 }}
                tickLine={{ stroke: "#cbd5e1" }}
                axisLine={{ stroke: "#cbd5e1" }}
                interval="preserveStartEnd"
                minTickGap={30}
              />

              {/* Y-Axis with price labels */}
              <YAxis
                domain={yAxis.domain}
                // Cuts the average off. Else Recharts widens the domain for it.
                allowDataOverflow
                ticks={yAxis.ticks}
                interval={0}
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
                // When it fits on neither side of the pointer it starts at the
                // axis, and must end with the chart: the card cuts off the rest.
                wrapperStyle={{ maxWidth: `calc(100% - ${yAxis.width}px)` }}
                content={<PriceTooltip currency={currency} hasVolume={hasVolume} announceIn={liveRegion} />}
                cursor={{
                  stroke: "#3b82f6",
                  strokeWidth: 1,
                  strokeDasharray: "5 5",
                }}
              />

              {/* Release Date Reference Line */}
              {releaseDay !== null && showRelease && (
                <ReferenceLine
                  x={releaseDay}
                  stroke="#ef4444"
                  strokeWidth={2}
                  strokeDasharray="3 3"
                  label={{
                    value: "Release Date",
                    position: "top",
                    textAnchor: releaseAnchor,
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
                  shape={SalesBar}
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
                dot={PriceDot}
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
