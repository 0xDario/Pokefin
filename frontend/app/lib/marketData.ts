import {
  ChartTimeframe,
  PriceHistoryEntry,
  Product,
  ProductReturnMetrics,
  SalesHistoryEntry,
} from "../components/ProductPrices/types";
import { parseRecordedAt } from "./format";
import { DAY_MS, dateKeyUtcMs, recordedDayKey, returnAnchorToleranceDays } from "./marketMath";
import { utcMidnightMs } from "./marketPulse";
import { derivedFromPrice, resolvePrice } from "./priceGuard";
import { localDateKey } from "./validation";

export type MarketSummaryRow = {
  id: number;
  usd_price: number | null;
  url: string | null;
  // max(product_price_history.recorded_at) for the product. Optional because
  // a deployment can reach a database that has not run migration 0023 yet;
  // see mapMarketSummaryRowToProduct for what happens then.
  price_recorded_at?: string | null;
  last_updated: string | null;
  variant: string | null;
  image_url: string | null;
  sku: string | null;
  set_id: number | null;
  set_name: string | null;
  set_code: string | null;
  set_release_date: string | null;
  set_expansion_type: string | null;
  generation_id: number | null;
  generation_name: string | null;
  product_type_id: number | null;
  product_type_name: string | null;
  product_type_label: string | null;
  return_1d: number | null;
  return_7d: number | null;
  return_30d: number | null;
  return_90d: number | null;
  return_180d: number | null;
  return_365d: number | null;
  // Optional because a deployment can reach a database that has not run
  // migration 0026 yet; the UI then just omits the era number.
  set_era_number?: string | null;
};

export type SetAnalyticsRow = {
  key: string;
  name: string;
  code: string;
  generation: string;
  releaseDate: string | null;
  daysSinceRelease: number | null;
  productCount: number;
  avg30: number | null;
  avg90: number | null;
  avg365: number | null;
  median30: number | null;
  median90: number | null;
  median365: number | null;
  consistency90: number | null;
  consistency365: number | null;
  volatility90: number | null;
  maxDrawdown365: number | null;
  trend90: number | null;
  trend365: number | null;
  pricePerDay: number | null;
  momentumScore: number | null;
  investScore: number | null;
  rank: number | null;
};

const TIMEFRAME_TO_DAYS: Record<ChartTimeframe, number> = {
  "7D": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
};

export function getDaysForTimeframe(timeframe: ChartTimeframe): number {
  return TIMEFRAME_TO_DAYS[timeframe];
}

/**
 * First UTC day to read for a chart of this range: far enough back for the
 * price its return starts from (marketMath.rangePoints), and a day more in case
 * midnight UTC passes while the page is open.
 */
export function getHistoryStartDate(timeframe: ChartTimeframe): string {
  const days = getDaysForTimeframe(timeframe);
  return toDateKey(utcMidnightMs() - (days + returnAnchorToleranceDays(days) + 1) * DAY_MS);
}

/** The most price rows one product has between getHistoryStartDate and today. */
export function getHistoryRowLimit(timeframe: ChartTimeframe): number {
  const days = getDaysForTimeframe(timeframe);
  return days + returnAnchorToleranceDays(days) + 2;
}

export type VolumeSeriesPoint = {
  date: string;
  volume: number;
  isWeekly: boolean;
  /**
   * The figure was read before its day or week was over, and nothing newer has
   * come in since. "running" when the visitor's today and the visitor's day of
   * the reading are both in it. "past" when it is over for the visitor.
   * "checked" when the reading has the name of another day: what was read at
   * 04:00 UTC is headed 11 pm of the evening before in Toronto.
   */
  unfinished?: "running" | "checked" | "past";
};

// Timeframes covering at most this many days render one volume bar per day
// (7D and 1M); longer timeframes aggregate into Monday-start weekly buckets.
// The scraper only maintains ~30 trailing daily buckets, so a daily-only 3M
// chart would render its first ~60 days as zero even though backfilled
// weekly rows cover them — 3M and up must take the weekly merge path.
const DAILY_VOLUME_MAX_DAYS = 35;

function toDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function mondayOfWeek(ms: number): number {
  return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS; // Sunday is 0
}

/**
 * Build a sales-volume series on the chart's calendar: UTC days, from `days`
 * days ago up to today.
 * Short timeframes (<= DAILY_VOLUME_MAX_DAYS) get one point per day from
 * granularity='day' rows; longer timeframes get Monday-week-start buckets
 * that prefer summed day rows and fall back to the TCGPlayer 'week' row
 * (whose bucket_dates are Mondays).
 *
 * Only days and weeks with a figure get a point. TCGplayer sends an explicit 0
 * for a day without a sale, so a missing day, or one whose quantity could not
 * be read (null), is unknown: a 0 there would say "0 sold" where Market Pulse
 * says that the figure is missing. When nothing in the window has a figure the
 * series is empty and the caller renders the no-volume layout.
 *
 * A day or a week is finished once a newer row exists. The clock cannot tell:
 * on a Monday before the product's visit, last week's Sunday is still what was
 * sold when it was read. An old 0 from before the day of the visit is left
 * alone: for a product without sales the scraper writes no row for that day, so
 * its newest one is a whole day.
 *
 * `readAt` is when the figures were read: recorded_at of the newest price,
 * which comes from the same visit.
 */
export function buildVolumeSeries(
  sales: SalesHistoryEntry[],
  timeframe: ChartTimeframe,
  referenceDate: Date = new Date(),
  readAt?: string
): VolumeSeriesPoint[] {
  const days = getDaysForTimeframe(timeframe);
  const todayMs = utcMidnightMs(referenceDate);
  const startMs = todayMs - days * DAY_MS;

  const newestRow = sales.reduce((newest, { bucket_date }) => (bucket_date > newest ? bucket_date : newest), "");
  const today = localDateKey(referenceDate);
  const readDay = recordedDayKey(readAt) ?? "";
  const readDayName = readDay && localDateKey(parseRecordedAt(readAt));
  const unfinished = (firstDay: string, lastDay: string, volume: number): Pick<VolumeSeriesPoint, "unfinished"> => {
    if (newestRow > lastDay) return {};
    const covers = (day: string) => firstDay <= day && day <= lastDay;
    const isOver = today > lastDay;
    if (!covers(readDayName) && (covers(readDay) || !isOver)) return { unfinished: "checked" };
    if (!isOver) return { unfinished: "running" };
    return volume > 0 || covers(readDay) ? { unfinished: "past" } : {};
  };

  if (days <= DAILY_VOLUME_MAX_DAYS) {
    const startKey = toDateKey(startMs);
    const endKey = toDateKey(todayMs);

    const volumeByDay = new Map<string, number>();
    for (const { granularity, bucket_date, quantity_sold } of sales) {
      if (granularity !== "day" || quantity_sold === null) continue;
      if (bucket_date < startKey || bucket_date > endKey) continue;
      volumeByDay.set(bucket_date, (volumeByDay.get(bucket_date) ?? 0) + quantity_sold);
    }

    return [...volumeByDay]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([date, volume]) => ({ date, volume, isWeekly: false, ...unfinished(date, date, volume) }));
  }

  const firstMonday = mondayOfWeek(startMs);
  const lastMonday = mondayOfWeek(todayMs);

  const daysByWeek = new Map<number, Map<number, number>>();
  const weekRowByWeek = new Map<number, number>();
  let firstDayMs = Infinity;
  let lastDayMs = -Infinity;
  for (const { granularity, bucket_date, quantity_sold } of sales) {
    const bucketMs = dateKeyUtcMs(bucket_date);
    if (bucketMs === null || quantity_sold === null) continue;
    const week = mondayOfWeek(bucketMs);
    if (week < firstMonday || week > lastMonday) continue;
    if (granularity === "day") {
      const weekDays = daysByWeek.get(week) ?? new Map<number, number>();
      weekDays.set(bucketMs, (weekDays.get(bucketMs) ?? 0) + quantity_sold);
      daysByWeek.set(week, weekDays);
      firstDayMs = Math.min(firstDayMs, bucketMs);
      lastDayMs = Math.max(lastDayMs, bucketMs);
    } else if (!weekRowByWeek.has(week)) {
      weekRowByWeek.set(week, quantity_sold);
    }
  }

  const result: VolumeSeriesPoint[] = [];
  for (let week = firstMonday; week <= lastMonday; week += 7 * DAY_MS) {
    const weekDays = daysByWeek.get(week);
    const weekRow = weekRowByWeek.get(week);
    let volume = weekRow;
    if (weekDays) {
      // The first and the last week of daily figures can be cut short. Any
      // other day without a figure leaves the week without a total, unless
      // TCGplayer's own figure for the week is there.
      const expectedDays =
        (Math.min(week + 6 * DAY_MS, lastDayMs) - Math.max(week, firstDayMs)) / DAY_MS + 1;
      if (weekRow !== undefined || weekDays.size === expectedDays) {
        // A cut-short sum can stand beside a complete week row, so take the
        // larger of the two.
        const daySum = [...weekDays.values()].reduce((sum, units) => sum + units, 0);
        volume = Math.max(daySum, weekRow ?? 0);
      }
    }
    if (volume === undefined) continue;
    result.push({
      // The first Monday can precede the chart window; clamp it to the window
      // start so the calendar merge in PriceChart doesn't drop the bucket.
      date: toDateKey(Math.max(week, startMs)),
      volume,
      isWeekly: true,
      ...unfinished(toDateKey(week), toDateKey(week + 6 * DAY_MS), volume),
    });
  }
  return result;
}

export function buildProductReturnMetrics(
  row: Pick<
    MarketSummaryRow,
    | "return_1d"
    | "return_7d"
    | "return_30d"
    | "return_90d"
    | "return_180d"
    | "return_365d"
  >
): ProductReturnMetrics {
  return {
    "1D": row.return_1d,
    "7D": row.return_7d,
    "1M": row.return_30d,
    "3M": row.return_90d,
    "6M": row.return_180d,
    "1Y": row.return_365d,
  };
}

/**
 * Withhold a price the summaries RPC reported as stale.
 *
 * 0023 already nulls usd_price on its side, so post-migration this is the
 * agreeing mirror rather than the enforcing guard — it is what makes the
 * frontend independent of a future revert of the SQL. When price_recorded_at
 * is absent entirely (the RPC predates 0023) there is no freshness signal to
 * judge by, and the price passes through: blanking the whole catalog on a
 * database that is merely behind on migrations would be a worse failure than
 * the stale prices this guards. /product/[id] does not share that gap — it
 * derives freshness from the price history it already fetches.
 */
function applySummaryPriceFreshness(row: MarketSummaryRow) {
  // A column that is absent entirely — not null, absent — means the RPC
  // predates 0023 and offers no freshness signal at all.
  return resolvePrice(
    row.usd_price,
    row.price_recorded_at === undefined
      ? { kind: "none" }
      : { kind: "timestamp", recordedAt: row.price_recorded_at }
  );
}

export function mapMarketSummaryRowToProduct(row: MarketSummaryRow): Product {
  const guarded = applySummaryPriceFreshness(row);
  return {
    id: row.id,
    usd_price: guarded.usdPrice,
    price_recorded_at: row.price_recorded_at ?? null,
    url: row.url ?? "",
    last_updated: row.last_updated ?? "",
    variant: row.variant,
    image_url: row.image_url,
    sku: row.sku,
    sets: row.set_id
      ? {
          id: row.set_id,
          name: row.set_name ?? "Unknown Set",
          code: row.set_code ?? "N/A",
          era_number: row.set_era_number ?? null,
          release_date: row.set_release_date ?? "",
          expansion_type: row.set_expansion_type ?? undefined,
          generation_id: row.generation_id ?? 0,
          generations: row.generation_id
            ? {
                id: row.generation_id,
                name: row.generation_name ?? "Unknown",
              }
            : undefined,
        }
      : null,
    product_types: row.product_type_id
      ? {
          id: row.product_type_id,
          name: row.product_type_name ?? "unknown",
          label: row.product_type_label ?? undefined,
        }
      : null,
    // Withheld with the price. Every return is anchored on the current price,
    // so a row that has none has nothing to measure from — and this mapper is
    // the layer that has to hold the line if the SQL gate is ever absent
    // (a database behind on 0023 sends the returns through ungated).
    returns: derivedFromPrice(guarded, () => buildProductReturnMetrics(row)),
  } as Product;
}

export function mapProductsQueryResultToProducts(data: any[]): Product[] {
  return data.map((item: any) => ({
    ...item,
    sets:
      Array.isArray(item.sets) && item.sets.length > 0
        ? {
            ...item.sets[0],
            generations:
              Array.isArray(item.sets[0]?.generations) &&
              item.sets[0].generations.length > 0
                ? item.sets[0].generations[0]
                : item.sets[0]?.generations,
          }
        : item.sets,
    product_types:
      Array.isArray(item.product_types) && item.product_types.length > 0
        ? item.product_types[0]
        : item.product_types,
    returns: null,
  }));
}

export function groupHistoryRowsByProduct(
  rows: Array<{ product_id: number; usd_price: number; recorded_at: string }>
): Record<number, PriceHistoryEntry[]> {
  const historyByProduct: Record<number, PriceHistoryEntry[]> = {};

  for (const entry of rows) {
    if (!historyByProduct[entry.product_id]) {
      historyByProduct[entry.product_id] = [];
    }
    historyByProduct[entry.product_id].push({
      usd_price: entry.usd_price,
      recorded_at: entry.recorded_at,
    });
  }

  for (const productId of Object.keys(historyByProduct)) {
    historyByProduct[Number(productId)].sort(
      (a, b) =>
        parseRecordedAt(a.recorded_at).getTime() -
        parseRecordedAt(b.recorded_at).getTime()
    );
  }

  return historyByProduct;
}
