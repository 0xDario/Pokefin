import {
  PriceHistoryEntry,
  SalesHistoryEntry,
} from "../components/ProductPrices/types";

export type PulseSignal =
  | "demand_surge"
  | "thin_supply"
  | "distribution"
  | "cooling"
  | "price_up"
  | "price_down"
  | "sales_up"
  | "sales_down"
  | "stable";

export type PulseTone = "gain" | "loss" | "warn" | "neutral";

export interface PulseSignalMeta {
  label: string;
  description: string;
  tone: PulseTone;
}

const PRICE_THRESHOLD_PCT = 2;
const VOLUME_THRESHOLD_PCT = 20;

export const PULSE_SIGNAL_META: Record<PulseSignal, PulseSignalMeta> = {
  demand_surge: {
    label: "Demand surge",
    description: "Price and sales both rising.",
    tone: "gain",
  },
  thin_supply: {
    label: "Thin supply",
    description: "Price rising while fewer units sell.",
    tone: "warn",
  },
  distribution: {
    label: "Distribution",
    description: "Price falling while more units sell.",
    tone: "loss",
  },
  cooling: {
    label: "Cooling off",
    description: "Price and sales both falling.",
    tone: "neutral",
  },
  price_up: {
    label: "Price up, sales steady",
    description: `The price rose ${PRICE_THRESHOLD_PCT}% or more in a month while sales moved less than ${VOLUME_THRESHOLD_PCT}%.`,
    tone: "gain",
  },
  price_down: {
    label: "Price down, sales steady",
    description: `The price fell ${PRICE_THRESHOLD_PCT}% or more in a month while sales moved less than ${VOLUME_THRESHOLD_PCT}%.`,
    tone: "loss",
  },
  sales_up: {
    label: "Sales up, price steady",
    description: `Sales rose ${VOLUME_THRESHOLD_PCT}% or more in a month while the price moved less than ${PRICE_THRESHOLD_PCT}%.`,
    tone: "neutral",
  },
  sales_down: {
    label: "Sales down, price steady",
    description: `Sales fell ${VOLUME_THRESHOLD_PCT}% or more in a month while the price moved less than ${PRICE_THRESHOLD_PCT}%.`,
    tone: "neutral",
  },
  stable: {
    label: "Stable",
    description: `In a month the price moved less than ${PRICE_THRESHOLD_PCT}% and sales less than ${VOLUME_THRESHOLD_PCT}%.`,
    tone: "neutral",
  },
};

// Every day in this module is a UTC day: bucket_date and snapshot_date are
// written as UTC dates, recorded_at is UTC, and the SQL functions these mirror
// count from current_date in a UTC database.
function toUtcDateKey(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** The UTC day `days` after the UTC day of `d` (before it when negative), as YYYY-MM-DD. */
function utcDayKeyFrom(d: Date, days: number): string {
  return toUtcDateKey(new Date(utcMidnightMs(d) + days * 86_400_000));
}

/** Whole days from one YYYY-MM-DD key to another. */
function daysBetweenKeys(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/**
 * Midnight UTC of the given instant, in epoch milliseconds.
 *
 * The one place this idiom lives. Every open-coded
 * Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) is another
 * chance to build a date in UTC and read it back in the viewer's zone — the
 * drift that made /product/[id] print the day before for every visitor west
 * of Greenwich.
 */
export function utcMidnightMs(d: Date = new Date()): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * The date part of a product_price_history.recorded_at value.
 *
 * recorded_at is `timestamp without time zone` written by the scraper from
 * datetime.now(timezone.utc), so its date part is a UTC date key. It is taken
 * by string split rather than by new Date(...): the value carries no offset,
 * so parsing it would attach the runtime's local zone and shift the day.
 * Null for anything that is not a leading YYYY-MM-DD.
 */
function toRecordedDateKey(recordedAt: string | null | undefined): string | null {
  if (!recordedAt) return null;
  const dateKey = recordedAt.split("T")[0].split(" ")[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : null;
}

/**
 * A recorded_at normalised so that two of them can be ordered by plain string
 * comparison. toRecordedDateKey accepts three spellings of the same instant
 * ("T", a space, and date-only), and a space (0x20) sorts before "T" (0x54) —
 * so comparing the raw values would rank "2026-08-11 23:00:00" below
 * "2026-08-11T04:00:00". Only the separator needs fixing; the rest of an ISO
 * timestamp already compares correctly as text.
 */
function toComparableRecordedAt(recordedAt: string): string {
  return recordedAt.replace(" ", "T");
}

/**
 * Whether a recorded price is recent enough to present as the current price.
 *
 * The freshness signal is deliberately the newest product_price_history row
 * for the product, never products.last_updated. That product-level field is
 * nullable for products that have never priced and is not itself an auditable
 * price event; the history row is the evidence that this exact value was
 * recorded. Failed upstream lookups write neither field, so only the history
 * also preserves the price series the guard is meant to judge.
 *
 * Mirrors the guard in migrations/0023_price_freshness_guard.sql, which
 * applies the identical rule to get_market_product_summaries — otherwise the
 * catalog and /product/[id] would contradict each other for the same product.
 * Keep both sides in sync.
 */
export function isPriceFresh(
  recordedAt: string | null | undefined,
  referenceDate: Date = new Date()
): boolean {
  const recordedDateKey = toRecordedDateKey(recordedAt);
  if (recordedDateKey === null) return false;

  return recordedDateKey >= utcDayKeyFrom(referenceDate, -PRICE_STALENESS_TOLERANCE_DAYS);
}

/**
 * The newest recorded_at in a price history, or null for an empty history.
 * groupHistoryRowsByProduct sorts ascending, but this scans rather than
 * trusting that: callers pass histories from several query paths.
 */
export function getLatestPriceRecordedAt(
  history: PriceHistoryEntry[] | null | undefined
): string | null {
  if (!history || history.length === 0) return null;

  let newest: string | null = null;
  let newestComparable = "";
  for (const entry of history) {
    const dateKey = toRecordedDateKey(entry.recorded_at);
    if (dateKey === null) continue;
    const comparable = toComparableRecordedAt(entry.recorded_at);
    if (newest === null || comparable > newestComparable) {
      newest = entry.recorded_at;
      newestComparable = comparable;
    }
  }
  return newest;
}

/**
 * A price to render, or null when there is nothing current to show.
 *
 * Null — meaning "unknown", not "free" — is what callers turn into "--", the
 * same treatment the volume and listings metrics give stale data. A price that
 * is merely non-null is not enough: six active products currently return no
 * TCGPlayer sales history, and two of them still carry the last price
 * that ever scraped successfully (55 and 95 days old as of 2026-08-11), which
 * without this guard renders as today's market price.
 */
export function getFreshUsdPrice(
  usdPrice: number | null | undefined,
  recordedAt: string | null | undefined,
  referenceDate: Date = new Date()
): number | null {
  if (usdPrice === null || usdPrice === undefined || Number.isNaN(usdPrice)) {
    return null;
  }
  return isPriceFresh(recordedAt, referenceDate) ? usdPrice : null;
}

/**
 * Whether a listings snapshot is recent enough to describe the market now.
 *
 * Supply metrics have no equivalent of the sales-window hole/staleness checks
 * — there is exactly one row to look at — so without this a stalled scraper
 * would keep presenting the last snapshot as current, and days-of-supply
 * would be derived from it.
 */
export function isListingsSnapshotFresh(
  snapshotDate: string | null | undefined,
  referenceDate: Date = new Date()
): boolean {
  if (!snapshotDate) return false;
  return snapshotDate >= utcDayKeyFrom(referenceDate, -LISTINGS_STALENESS_TOLERANCE_DAYS);
}

/**
 * Percent change of the current window vs the prior window.
 * Null when either input is null or the prior window is 0 (no baseline).
 */
export function getVolumeTrendPercent(
  current: number | null,
  prior: number | null
): number | null {
  if (current === null || prior === null || prior === 0) return null;
  return ((current - prior) / prior) * 100;
}

/** Fewer days of sales than this give no rate worth showing. */
const SUPPLY_MIN_DAYS = 7;

/**
 * How many days the currently listed quantity would last at the rate of the
 * trailing 30-day window. `daysOnSale` is how many of its days the total is
 * made of (getDaysOnSale30d): 30, or fewer for a new product, whose rate would
 * otherwise come out too low. Null when an input is null, when nothing sold,
 * or with less than a week of sales.
 */
export function getDaysOfSupply(
  totalQuantityAvailable: number | null,
  unitsSold30d: number | null,
  daysOnSale: number
): number | null {
  if (
    totalQuantityAvailable === null ||
    unitsSold30d === null ||
    unitsSold30d === 0 ||
    daysOnSale < SUPPLY_MIN_DAYS
  ) {
    return null;
  }
  return totalQuantityAvailable / (unitsSold30d / daysOnSale);
}

// When TCGplayer returns buckets at all, it includes explicit zeros for the
// days without a sale, so a day MISSING between collected ones means "no data
// collected", not "nothing sold". (For some products it returns no buckets;
// those products have no rows here and no figures.) The current-day bucket is
// partial and the scraper runs once a day, so the newest bucket normally
// trails today by a day or two. Anything beyond that tolerance means daily
// coverage has stopped and a window sum would silently undercount.
// Mirror of the staleness guard in migrations/0018_volume_staleness_guard.sql,
// which applies the identical rule to the RPC that feeds /market and /prices —
// otherwise those pages and /product/[id] contradict each other for the same
// product. TCGPlayer's current-day bucket is partial and the scraper visits
// each product about once a day, so a few days of lag is normal operation.
// Keep both sides in sync.
const DAILY_DATA_STALENESS_TOLERANCE_DAYS = 3;

// A 30-day window is complete once unbroken daily rows cover at least this many
// of its days. Mirrors migrations/0037_volume_windows_complete_days.sql.
const COMPLETE_WINDOW_MIN_DAYS = 28;

// Listings are snapshotted once per product per day, so the newest snapshot
// normally trails today by a day at most. Beyond this the depth on screen is
// no longer describing the market a buyer would see. Mirrors the guard in
// migrations/0022_listings_freshness_guard.sql — keep both sides in sync.
const LISTINGS_STALENESS_TOLERANCE_DAYS = 3;

// A price is a far slower signal than a daily volume bucket, so it gets a far
// wider tolerance than the 3 days above. The scraper re-prices each product at
// most once per 23h, so a healthy product gains a history row about daily and
// single missed days are routine (a skipped cron tick, a rate limit, one 5xx);
// blanking the catalog on those would hide data that is still a fair
// description of the market, since sealed prices move on the order of
// percent-per-week. Two full weeks with nothing recorded cannot be a blip — it
// means the product is not currently producing usable price data. 14 also
// keeps a rendered
// price inside half of the shortest return window on screen (1M / 30 days), so
// a price can never be more than half its own return window out of date.
// Mirror of the guard in migrations/0023_price_freshness_guard.sql, which
// applies the identical rule to get_market_product_summaries and to the
// price_per_day input of get_set_analytics. Keep both sides in sync.
export const PRICE_STALENESS_TOLERANCE_DAYS = 14;

// The prior window's weekly fallback range (anchor-63 .. anchor-36, see
// getVolumeWindowAnchorKey) is 28 days, i.e. exactly four Monday-anchored
// buckets. Mirrors migrations/0037_volume_windows_complete_days.sql.
const PRIOR_WINDOW_WEEK_BUCKETS = 4;

// How far back a hole is told from the start of a product's sales figures.
// The rows sales_agg reads in migrations/0037_volume_windows_complete_days.sql.
const SALES_COVERAGE_DAYS = 67;

/** The sales trend compares two windows of 30 days, up to yesterday. */
const TREND_DAYS = 60;

/** Newest day bucket that carries a real quantity, or null. */
function newestUsableDayKey(sales: SalesHistoryEntry[]): string | null {
  let newest: string | null = null;
  for (const row of sales) {
    // A row whose quantity failed to parse means the day was visited but its
    // value is unknown. Letting its date count would make a run of unusable
    // trailing buckets look like fresh collection.
    if (row.granularity !== "day" || row.quantity_sold === null) continue;
    if (newest === null || row.bucket_date > newest) newest = row.bucket_date;
  }
  return newest;
}

/** Whether daily figures reach up to `offsetDays` days ago, give or take the normal lag. */
function hasSalesSince(sales: SalesHistoryEntry[], referenceDate: Date, offsetDays = 0): boolean {
  const newest = newestUsableDayKey(sales);
  return (
    newest !== null &&
    newest >= utcDayKeyFrom(referenceDate, -offsetDays - DAILY_DATA_STALENESS_TOLERANCE_DAYS)
  );
}

/**
 * The day the trailing sales windows end on (review N02).
 *
 * The bucket for the day of a visit is partial (main.py stores it and corrects
 * it on the next visit, about 23 hours later), so a product's newest bucket is
 * always partial and a window ending today held at most six full days plus a
 * fraction of one: steady demand read as a falling trend. Windows end on the
 * day before the newest usable bucket, never later than yesterday, while that
 * bucket is inside DAILY_DATA_STALENESS_TOLERANCE_DAYS; otherwise (stale or no
 * data) on yesterday. The prior window moves with the same anchor. Mirror of
 * window_anchor in migrations/0037_volume_windows_complete_days.sql.
 */
export function getVolumeWindowAnchorKey(
  sales: SalesHistoryEntry[],
  referenceDate: Date = new Date()
): string {
  const yesterdayKey = utcDayKeyFrom(referenceDate, -1);
  const newest = newestUsableDayKey(sales);
  if (newest === null || !hasSalesSince(sales, referenceDate)) return yesterdayKey;
  const dayBeforeNewest = utcDayKeyFrom(new Date(newest), -1);
  return dayBeforeNewest < yesterdayKey ? dayBeforeNewest : yesterdayKey;
}

type SalesWindow = {
  startKey: string;
  units: number;
  /** Days in the window that carry a quantity. */
  days: number;
  /** Every day has one, from the product's first figure or the window's start to the window's end. */
  unbroken: boolean;
};

/** The `days` days ending `offsetDays` before the anchor day. */
function readSalesWindow(
  sales: SalesHistoryEntry[],
  days: number,
  offsetDays: number,
  referenceDate: Date
): SalesWindow {
  const anchor = new Date(getVolumeWindowAnchorKey(sales, referenceDate));
  const startKey = utcDayKeyFrom(anchor, 1 - offsetDays - days);
  const endKey = utcDayKeyFrom(anchor, -offsetDays);

  // Only buckets carrying an actual quantity count as collected. A NULL
  // quantity is what parse_daily_sales_buckets writes for a malformed or
  // negative value from TCGplayer, i.e. "unknown": treating it as 0 would
  // understate the window while making it look fully covered. Mirrors SQL
  // SUM(), which skips NULLs.
  const oldestReadKey = utcDayKeyFrom(referenceDate, -SALES_COVERAGE_DAYS);
  let units = 0;
  let firstKey = endKey;
  const covered = new Set<string>();
  for (const row of sales) {
    if (row.granularity !== "day" || row.quantity_sold === null) continue;
    if (row.bucket_date >= oldestReadKey && row.bucket_date < firstKey) firstKey = row.bucket_date;
    if (row.bucket_date < startKey || row.bucket_date > endKey) continue;
    units += row.quantity_sold;
    covered.add(row.bucket_date);
  }

  // A hole at either end of the window counts like one in the middle.
  const expectedDays = daysBetweenKeys(firstKey > startKey ? firstKey : startKey, endKey) + 1;
  return {
    startKey,
    units,
    days: covered.size,
    unbroken: covered.size > 0 && covered.size === expectedDays,
  };
}

/**
 * Units sold over the `days` complete days that end `offsetDays` before the
 * anchor day (getVolumeWindowAnchorKey).
 *
 * Returns null (meaning "unknown", not "zero") when the daily data does not
 * actually cover the window:
 *   (a) no day row with a real quantity falls inside the window, or
 *   (b) the newest day bucket anywhere in the array is more than
 *       DAILY_DATA_STALENESS_TOLERANCE_DAYS older than referenceDate -
 *       offsetDays, so collection has stopped, or
 *   (c) a day of the window has no quantity (a skipped bucket, a partial
 *       upsert, an unreadable value), its first and last day included.
 * A product whose figures begin inside the window still reports its lifetime
 * total: the days before its first figure are not a hole. A trend
 * needs both windows complete; getPriorUnitsSold30d sees to that.
 */
export function getUnitsSoldWindow(
  sales: SalesHistoryEntry[],
  days: number,
  offsetDays = 0,
  referenceDate: Date = new Date()
): number | null {
  if (!hasSalesSince(sales, referenceDate, offsetDays)) return null;
  const window = readSalesWindow(sales, days, offsetDays, referenceDate);
  return window.unbroken ? window.units : null;
}

/**
 * How many days of the 30-day window have a figure and count towards the sales
 * rate. The days before a product was on sale do not, whether TCGplayer sends
 * nothing or a 0 for them: counting starts at the set's release, or at the
 * first sale when there were presales.
 */
export function getDaysOnSale30d(
  sales: SalesHistoryEntry[],
  releaseDate: string | null | undefined,
  referenceDate: Date = new Date()
): number {
  const endKey = getVolumeWindowAnchorKey(sales, referenceDate);
  const startKey = utcDayKeyFrom(new Date(endKey), -29);
  const releaseKey = toRecordedDateKey(releaseDate);
  const daily = sales.filter((row) => row.granularity === "day" && row.quantity_sold !== null);
  const hadSaleBy = (dayKey: string) =>
    daily.some((row) => row.quantity_sold! > 0 && row.bucket_date <= dayKey);

  const days = new Set(daily.map((row) => row.bucket_date));
  return [...days].filter(
    (day) =>
      day >= startKey &&
      day <= endKey &&
      (releaseKey === null || day >= releaseKey || hadSaleBy(day))
  ).length;
}

/**
 * Units sold in the 30 days before the current 30-day window: the baseline of
 * the volume trend, or null when there is nothing fair to compare with. That
 * is while either window is incomplete, and while the earlier one starts
 * before the set was released: a new product would otherwise be measured
 * against a few days of sales, or against the zeros before its release, and
 * falling sales would read as growth.
 *
 * Daily rows only reach about 30 days back at launch, so when they do not
 * cover the window this uses the Monday-anchored week rows: the four buckets
 * dated anchor-63 .. anchor-36, scaled from 28 to 30 days. The exact daily sum
 * wins whenever it is complete.
 *
 * Mirrors units_sold_prior_30d in
 * migrations/0037_volume_windows_complete_days.sql. Keep both sides in sync.
 */
export function getPriorUnitsSold30d(
  sales: SalesHistoryEntry[],
  referenceDate: Date = new Date(),
  releaseDate?: string | null
): number | null {
  const isComplete = (window: SalesWindow) =>
    window.unbroken && window.days >= COMPLETE_WINDOW_MIN_DAYS;
  const releaseKey = toRecordedDateKey(releaseDate);
  const releasedBy = (dayKey: string) => releaseKey === null || releaseKey <= dayKey;

  if (!isComplete(readSalesWindow(sales, 30, 0, referenceDate))) return null;

  const prior = readSalesWindow(sales, 30, 30, referenceDate);
  if (isComplete(prior) && releasedBy(prior.startKey)) return prior.units;

  const anchor = new Date(getVolumeWindowAnchorKey(sales, referenceDate));
  const startKey = utcDayKeyFrom(anchor, -63);
  const endKey = utcDayKeyFrom(anchor, -36);
  let weekTotal = 0;
  const weekBuckets = new Set<string>();
  for (const row of sales) {
    if (row.granularity !== "week" || row.quantity_sold === null) continue;
    if (row.bucket_date < startKey || row.bucket_date > endKey) continue;
    weekTotal += row.quantity_sold;
    weekBuckets.add(row.bucket_date);
  }
  // With a bucket missing (an interrupted annual backfill, a failed upsert, a
  // null quantity) scaling anyway would understate the baseline and inflate
  // the trend, so all four are required.
  return weekBuckets.size === PRIOR_WINDOW_WEEK_BUCKETS && releasedBy(startKey)
    ? Math.round((weekTotal * 30) / 28)
    : null;
}

/**
 * Classify the price/volume regime over the last 30 days. Both inputs are
 * percentages. Null only when one of them is missing (getPulseMissingReason
 * then says which): "stable" means that neither passed its threshold.
 */
export function getPulseSignal(
  priceReturn30dPct: number | null,
  volumeTrendPct: number | null
): PulseSignal | null {
  if (priceReturn30dPct === null || volumeTrendPct === null) return null;

  const priceUp = priceReturn30dPct >= PRICE_THRESHOLD_PCT;
  const priceDown = priceReturn30dPct <= -PRICE_THRESHOLD_PCT;
  const volumeUp = volumeTrendPct >= VOLUME_THRESHOLD_PCT;
  const volumeDown = volumeTrendPct <= -VOLUME_THRESHOLD_PCT;

  if (priceUp && volumeUp) return "demand_surge";
  if (priceUp && volumeDown) return "thin_supply";
  if (priceDown && volumeUp) return "distribution";
  if (priceDown && volumeDown) return "cooling";
  if (priceUp) return "price_up";
  if (priceDown) return "price_down";
  if (volumeUp) return "sales_up";
  if (volumeDown) return "sales_down";
  return "stable";
}

/**
 * Why Market Pulse has no signal: one sentence per missing input. Null when
 * both inputs exist (getPulseSignal then names the signal).
 */
export function getPulseMissingReason({
  hasPrice,
  priceReturn30d,
  salesHistory,
  unitsSold30d,
  unitsSoldPrior30d,
  releaseDate,
  referenceDate = new Date(),
}: {
  hasPrice: boolean;
  priceReturn30d: number | null;
  /** The rows behind the two totals. Null when they could not be read. */
  salesHistory: SalesHistoryEntry[] | null;
  unitsSold30d: number | null;
  unitsSoldPrior30d: number | null;
  releaseDate: string | null | undefined;
  referenceDate?: Date;
}): string | null {
  const reasons: string[] = [];
  if (!hasPrice) reasons.push("There is no current price to measure a change to.");
  else if (priceReturn30d === null) reasons.push("There is no price from a month ago to compare with.");

  if (salesHistory === null) {
    reasons.push("The sales figures could not be loaded. Try again in a few minutes.");
  } else if (unitsSold30d === null) {
    // A product's first figure is for the day it was fetched on, which every
    // window leaves out because it is not over: that is no hole.
    const lastFullDay = getVolumeWindowAnchorKey(salesHistory, referenceDate);
    const hasFullDay = salesHistory.some(
      (row) => row.granularity === "day" && row.bucket_date <= lastFullDay
    );
    reasons.push(
      !hasSalesSince(salesHistory, referenceDate)
        ? "There are no recent sales figures."
        : hasFullDay
          ? "Some days of the last 30 have no sales figures, so there is no 30-day total."
          : "The first full day of sales is not over yet, so there are no sales totals."
    );
  } else if (unitsSoldPrior30d === null) {
    const releaseKey = toRecordedDateKey(releaseDate);
    const isNew = releaseKey !== null && releaseKey >= utcDayKeyFrom(referenceDate, -TREND_DAYS);
    reasons.push(
      `A sales trend needs two full 30-day periods of sales figures, and ${
        isNew ? "there is less than that so far" : "some of those days have none"
      }.`
    );
  } else if (unitsSoldPrior30d === 0) {
    reasons.push("Nothing sold in the 30 days before these, so there is no sales trend.");
  }
  return reasons.length > 0 ? reasons.join(" ") : null;
}
