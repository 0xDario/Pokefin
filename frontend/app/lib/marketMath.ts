/**
 * Market math shared by the server (serverMarketData), the Market table,
 * the product page, the catalog cards (ReturnMetrics) and PriceChart.
 *
 * Isomorphic: no "use client", no "server-only", no React. Every function is
 * pure and takes USD prices. Percent metrics are unit-free, so converting to
 * CAD first would not change any result (FX is a single multiply); callers
 * convert prices for display only.
 *
 * Mirrors the SQL in get_set_analytics / get_market_product_summaries where
 * both compute the same thing (population std-dev, drawdown only against a
 * positive running peak). Keep them in step.
 */
import { recordedAtDateKey } from "./format";
import { utcMidnightMs } from "./marketPulse";

export const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * Windows and factors. Exported so /methodology and metricDefinitions.ts
 * (WP24) import the numbers instead of retyping them. Changing one changes a
 * number shown on the site: do it only with a methodology version bump.
 */

/** Days in a year, for CAGR and for annualising volatility. */
export const DAYS_PER_YEAR = 365;

/** Daily volatility times this is annualised volatility (sqrt(365), about 19.1). */
export const ANNUALISATION_FACTOR = Math.sqrt(DAYS_PER_YEAR);

/**
 * Product pages and the Market table: volatility over the newest 30 daily
 * prices (points, not calendar days), annualised.
 */
export const PRODUCT_VOLATILITY_LOOKBACK_POINTS = 30;

/**
 * Set Analytics fallback (serverMarketData, used only when the SQL
 * get_set_analytics read fails). The short window feeds volatility and the
 * short trend, the long window (a 1Y range, see rangePoints) feeds max
 * drawdown and the long trend. The same windows as get_market_product_metrics
 * in migrations/0054_market_return_windows.sql; marketMath.test.ts pins them
 * to that file.
 */
export const SET_FALLBACK_SHORT_WINDOW_DAYS = 90;
export const SET_FALLBACK_LONG_WINDOW_DAYS = 365;

/** Return windows used across the site, in calendar days. */
export const RETURN_WINDOW_DAYS = {
  "1D": 1,
  "7D": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
} as const;

export type ReturnWindowLabel = keyof typeof RETURN_WINDOW_DAYS;

/** One product_price_history row. Structural, so any history type fits. */
export interface HistoryRow {
  recorded_at: string;
  usd_price: number;
}

/** One price per UTC calendar day. */
export interface DailyPoint {
  dateKey: string;
  price: number;
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * "YYYY-MM-DD" to epoch ms at UTC midnight, or null for anything else.
 * No Date parsing of the string, so the runtime zone cannot shift the day.
 */
export function dateKeyUtcMs(dateKey: string | null | undefined): number | null {
  if (!dateKey) return null;
  const match = DATE_KEY_RE.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Date.UTC(year, month - 1, day);
}

/**
 * A set's release_date ("2026-03-27", or with a time part) as UTC-midnight
 * epoch ms, or null for anything else.
 */
export function releaseDateUtcMs(releaseDate?: string | null): number | null {
  if (!releaseDate) return null;
  return dateKeyUtcMs(releaseDate.split("T")[0].split(" ")[0]);
}

/** Whether a set's release date is still to come. Not on the day itself (UTC). */
export function isUpcomingRelease(
  releaseDate: string | null | undefined,
  todayUtcMs: number = utcMidnightMs()
): boolean {
  const releaseMs = releaseDateUtcMs(releaseDate);
  return releaseMs !== null && releaseMs > todayUtcMs;
}

/**
 * Whole UTC days from `startUtcMs` to `todayUtcMs`, floored. Null when there
 * is no start, or when it is still to come.
 */
export function daysSinceUtcMs(
  startUtcMs: number | null,
  todayUtcMs: number = utcMidnightMs()
): number | null {
  if (startUtcMs === null || startUtcMs > todayUtcMs) return null;
  return Math.floor((todayUtcMs - startUtcMs) / DAY_MS);
}

/** value / days, or null when either is missing or days is not positive. */
export function perDay(value: number | null, days: number | null): number | null {
  if (value === null || days === null || days <= 0) return null;
  return value / days;
}

/**
 * The UTC calendar day of a recorded_at value, by string split.
 * recorded_at is `timestamp without time zone` holding UTC, so its date part
 * IS the UTC day; parsing it with new Date() would attach the runtime zone.
 */
export function recordedDayKey(recordedAt: string | null | undefined): string | null {
  if (!recordedAt) return null;
  const dateKey = recordedAt.trim().split("T")[0].split(" ")[0];
  return DATE_KEY_RE.test(dateKey) ? dateKey : null;
}

/**
 * History (oldest first) collapsed to the first reading of each UTC day,
 * oldest first.
 */
export function toDailyPoints(
  history: readonly HistoryRow[] | undefined
): DailyPoint[] {
  if (!history || history.length === 0) return [];

  const byDay = new Map<string, number>();
  for (const entry of history) {
    const dateKey = recordedDayKey(entry.recorded_at);
    if (dateKey === null) continue;
    if (!byDay.has(dateKey)) byDay.set(dateKey, entry.usd_price);
  }

  return Array.from(byDay, ([dateKey, price]) => ({ dateKey, price })).sort((a, b) =>
    a.dateKey < b.dateKey ? -1 : 1
  );
}

/** Percent change from `from` to `to`. Null when `from` is not positive. */
export function percentChange(from: number, to: number): number | null {
  if (!(from > 0)) return null;
  return ((to - from) / from) * 100;
}

/**
 * How many days before its target day a return's past price may be recorded.
 * The same limits as get_market_product_returns (migration 0054) and
 * RETURN_ANCHORS in serverMarketData.ts: without them a hole in the history
 * would show a 60-day change as a one-month return. 1D compares with the day
 * before and nothing older.
 */
export function returnAnchorToleranceDays(days: number): number {
  if (days <= 1) return 0;
  return days <= 30 ? 7 : 14;
}

/** "YYYY-MM-DD" of the UTC day `days` before the UTC day of `referenceDate`. */
function utcDayKeyBefore(referenceDate: Date, days: number): string {
  return new Date(utcMidnightMs(referenceDate) - days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The daily prices a range of `days` covers, oldest first. The range begins
 * with the price a return over those days starts from: the newest one recorded
 * on or before its first day, if that is recent enough
 * (returnAnchorToleranceDays). Charts, drawdowns and sparklines all use this,
 * so none of them can disagree with the return beside it.
 *
 * `fromStart` is false when there is no such price: the product is younger
 * than the range, or its history has a hole there. The points then begin with
 * the first price inside the range.
 */
export function rangePoints(
  points: readonly DailyPoint[],
  days: number,
  referenceDate: Date = new Date()
): { points: DailyPoint[]; fromStart: boolean } {
  const firstDay = utcDayKeyBefore(referenceDate, days);
  const oldestStart = utcDayKeyBefore(referenceDate, days + returnAnchorToleranceDays(days));
  let start = points.findIndex((point) => point.dateKey > firstDay);
  if (start === -1) start = points.length;
  const fromStart = start > 0 && points[start - 1].dateKey >= oldestStart;
  return { points: points.slice(fromStart ? start - 1 : start), fromStart };
}

/**
 * N-day return: newest reading vs the newest reading whose UTC date is on or
 * before (the UTC date of `referenceDate`) minus `days`. Null when the newest
 * reading is itself on or before that day (no current point to measure to),
 * when no reading is old enough or the closest one is too old for the window
 * (returnAnchorToleranceDays), or when the past price is not positive. A 1D
 * return therefore needs a price from today and one from yesterday.
 * History must be oldest first.
 */
export function getReturnPercent(
  history: readonly HistoryRow[] | undefined,
  days: number,
  referenceDate: Date = new Date()
): number | null {
  if (!history || history.length < 2) return null;

  const latestEntry = history[history.length - 1];

  // Same anchor as the get_market_product_summaries RPC this stands in for:
  // UTC calendar days, `day <= current_date - N` (review F122). Not
  // `now - N x 24h`: before the day's scrape an instant comparison rejected
  // the anchor-day row the RPC uses and fell back to an older one.
  const targetKey = utcDayKeyBefore(referenceDate, days);

  // The newest reading must fall after the target day, or there is no "now"
  // to measure to, and the loop below would return a flat 0% against itself.
  const latestKey = recordedAtDateKey(latestEntry.recorded_at);
  if (latestKey === null || latestKey <= targetKey) return null;

  for (let i = history.length - 1; i >= 0; i -= 1) {
    const key = recordedAtDateKey(history[i].recorded_at);
    if (key !== null && key <= targetKey) {
      const gapDays = (Date.parse(targetKey) - Date.parse(key)) / DAY_MS;
      return gapDays <= returnAnchorToleranceDays(days)
        ? percentChange(history[i].usd_price, latestEntry.usd_price)
        : null;
    }
  }

  return null;
}

/**
 * Compound annual growth between two prices at two instants. Null when a
 * price is not positive or the span is shorter than a year: raising a few
 * days of movement to a yearly rate printed figures like +393% for a 2.66%
 * week.
 */
export function cagrPercent(
  startPrice: number,
  endPrice: number,
  startMs: number | null,
  endMs: number | null
): number | null {
  if (!(startPrice > 0) || !(endPrice > 0)) return null;
  if (startMs === null || endMs === null) return null;
  const years = (endMs - startMs) / (DAYS_PER_YEAR * DAY_MS);
  if (!(years >= 1) || !Number.isFinite(years)) return null;
  return (Math.pow(endPrice / startPrice, 1 / years) - 1) * 100;
}

/** A change since a product's first recorded price, per year once there is a year of it. */
export interface TrackedGrowth {
  /** UTC day of the first recorded price. */
  since: string;
  changePercent: number | null;
  /** Null when less than a year has been recorded. */
  cagr: number | null;
}

/**
 * Growth from a product's first recorded price to the newest one in `history`.
 * Counted in UTC days, so a scrape at another hour does not cut a year short.
 * Null without two different days to measure between.
 */
export function getTrackedGrowth(
  first: HistoryRow | null | undefined,
  history: readonly HistoryRow[] | undefined
): TrackedGrowth | null {
  const last = history?.[history.length - 1];
  const since = recordedDayKey(first?.recorded_at);
  const until = recordedDayKey(last?.recorded_at);
  if (!first || !last || since === null || until === null || since >= until) return null;
  return {
    since,
    changePercent: percentChange(first.usd_price, last.usd_price),
    cagr: cagrPercent(first.usd_price, last.usd_price, dateKeyUtcMs(since), dateKeyUtcMs(until)),
  };
}

/** The largest fall in a price series, and where it began and ended. */
export interface Drawdown {
  /** Positive: 25 means the price fell 25% from a prior peak. 0 if it never fell. */
  percent: number;
  peakIndex: number;
  troughIndex: number;
}

/**
 * Largest peak-to-trough fall of a price series. Null for fewer than 2 prices.
 * A non-positive peak is skipped, like the SQL's `WHEN running_peak > 0`.
 */
export function findMaxDrawdown(prices: readonly number[]): Drawdown | null {
  if (prices.length < 2) return null;

  let peakIndex = 0;
  const max: Drawdown = { percent: 0, peakIndex: 0, troughIndex: 0 };

  prices.forEach((price, index) => {
    const peak = prices[peakIndex];
    if (price > peak) {
      peakIndex = index;
      return;
    }
    if (!(peak > 0)) return;
    const percent = ((peak - price) / peak) * 100;
    if (percent > max.percent) Object.assign(max, { percent, peakIndex, troughIndex: index });
  });

  return max;
}

/** findMaxDrawdown's percent alone. */
export function maxDrawdownPercent(prices: readonly number[]): number | null {
  return findMaxDrawdown(prices)?.percent ?? null;
}

/** Max drawdown over a range (rangePoints) of the daily series. */
export function getMaxDrawdownPercent(
  history: readonly HistoryRow[] | undefined,
  days: number,
  referenceDate: Date = new Date()
): number | null {
  const { points } = rangePoints(toDailyPoints(history), days, referenceDate);
  return maxDrawdownPercent(points.map((point) => point.price));
}

/**
 * "daily": population std-dev of day-over-day percent changes, the unit
 * /stats and the SQL (stddev_pop) use.
 * "annualised": the daily figure times sqrt(365), the unit the Market table
 * and the product page use. About 19x the daily figure.
 */
export type VolatilityUnit = "daily" | "annualised";

/**
 * Volatility of a daily price series in the given unit. There is no default
 * unit on purpose: every caller states which one it shows. Null for fewer
 * than 3 prices or fewer than 2 usable changes.
 */
export function volatilityPercent(
  prices: readonly number[],
  unit: VolatilityUnit
): number | null {
  if (prices.length < 3) return null;

  const changes: number[] = [];
  for (let i = 1; i < prices.length; i += 1) {
    const previous = prices[i - 1];
    if (!(previous > 0)) continue;
    changes.push(((prices[i] - previous) / previous) * 100);
  }
  if (changes.length < 2) return null;

  const mean = changes.reduce((sum, value) => sum + value, 0) / changes.length;
  const variance =
    changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / changes.length;
  const daily = Math.sqrt(variance);

  return unit === "annualised" ? daily * ANNUALISATION_FACTOR : daily;
}

/**
 * Volatility over the newest `lookbackPoints` daily prices (at least 3).
 * Points, not calendar days: a day with no reading is skipped, as before.
 */
export function getVolatilityPercent(
  history: readonly HistoryRow[] | undefined,
  { lookbackPoints, unit }: { lookbackPoints: number; unit: VolatilityUnit }
): number | null {
  const prices = toDailyPoints(history).map((point) => point.price);
  return volatilityPercent(prices.slice(-Math.max(lookbackPoints, 3)), unit);
}

/** The figures a product's own price history gives, however old its last price is. */
export interface HistoryMetrics {
  /** Since the first recorded price. Null until a year has been recorded. */
  cagr: number | null;
  /** Over the last year (a 1Y range). */
  maxDrawdown: number | null;
  /** Annualised. */
  volatility30d: number | null;
}

/**
 * CAGR, max drawdown and volatility as the Market table and the product page
 * show them. `history` is one product's last year of prices, oldest first, and
 * `first` its first price ever recorded. CAGR runs up to the newest price, so
 * callers withhold it with that price; the other two describe the recorded
 * series and stay.
 */
export function getHistoryMetrics(
  history: readonly HistoryRow[] | undefined,
  first: HistoryRow | null | undefined,
  referenceDate: Date = new Date()
): HistoryMetrics {
  return {
    cagr: getTrackedGrowth(first, history)?.cagr ?? null,
    maxDrawdown: getMaxDrawdownPercent(history, RETURN_WINDOW_DAYS["1Y"], referenceDate),
    volatility30d: getVolatilityPercent(history, {
      lookbackPoints: PRODUCT_VOLATILITY_LOOKBACK_POINTS,
      unit: "annualised",
    }),
  };
}

/** The prices of a range, for a sparkline. Same start as the return over those days. */
export function getRangePrices(
  history: readonly HistoryRow[] | undefined,
  days: number,
  referenceDate: Date = new Date()
): number[] {
  return rangePoints(toDailyPoints(history), days, referenceDate).points.map((point) => point.price);
}
