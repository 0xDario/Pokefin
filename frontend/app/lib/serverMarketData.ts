import "server-only";

import { cache } from "react";
import { unstable_cache } from "next/cache";
import {
  PriceHistoryEntry,
  Product,
  ProductReturnMetrics,
  ProductVolumeMetrics,
  SalesHistoryEntry,
} from "../components/ProductPrices/types";
import {
  DEFAULT_EXCHANGE_RATE,
  ExchangeRateSnapshot,
  groupHistoryRowsByProduct,
  mapMarketSummaryRowToProduct,
  mapProductsQueryResultToProducts,
  MarketSummaryRow,
  SetAnalyticsRow,
} from "./marketData";
import {
  getLatestPriceRecordedAt,
  utcMidnightMs,
} from "./marketPulse";
import { CACHE_TAGS } from "./cacheTags";
import { recordedAtDateKey } from "./format";
import {
  createMarketDataSupabaseClient,
  type MarketDataSupabaseClient,
} from "./marketDatabase";
import { derivedFromPrice, resolvePrice } from "./priceGuard";
import { logCaughtError, logSupabaseError } from "./logger";
import { getRevalidateSecret } from "./revalidateSecret";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a market cache may be served without a refresh when the scraper
 * reports its runs. main.py calls POST /api/revalidate after every run that
 * wrote data, which marks these tags stale within seconds, so this is only the
 * backstop for a run that never reported (scraper host down, hook
 * misconfigured). One day, not an hour: a product is re-priced at most once
 * per 23 hours, so an hourly clock re-ran the heaviest queries many times a
 * day for identical output (review F151, F123).
 *
 * The backstop also bounds values computed from the clock, not the data: the
 * 14-day price-freshness cutoff the RPC applies at call time, and day counts
 * such as "days since release". If the scraper stops, a price can stay on a
 * page up to one day past its cutoff. Never raise this above a day, and never
 * replace it with `revalidate: false`.
 */
const DAILY_BACKSTOP_SECONDS = 24 * 60 * 60;

/**
 * Without REVALIDATE_SECRET nothing can tell the site about a scrape, and a
 * day-long cache would show yesterday's prices. An hour is what the site used
 * before the hook existed.
 */
const NO_HOOK_SECONDS = 60 * 60;

/**
 * The ISR period of every page that reads these caches too, because Next takes
 * the lowest revalidate it sees during a render.
 */
const MARKET_CACHE_SECONDS =
  getRevalidateSecret() === null ? NO_HOOK_SECONDS : DAILY_BACKSTOP_SECONDS;

/** How soon a page that had to render without some of its data tries again. */
const RETRY_SECONDS = 5 * 60;

/*
 * Never call one of the cached functions at the bottom of this file from
 * inside the callback of another. Next.js skips the cache for a nested
 * unstable_cache call and always runs the callback
 * (isNestedUnstableCache in next/dist/server/web/spec-extension/unstable-cache.js).
 * fetchProductDetail used to call getCachedMarketProductSummaries from inside
 * getCachedProductDetail, so every product-page cache miss re-ran
 * get_market_product_summaries: about 300 extra RPC calls an hour in
 * production (review F143, F151). Compose cached reads in plain async
 * functions instead, as getCachedProductDetail and getCachedSetAnalytics do.
 *
 * A function passed to unstable_cache throws on a failed read rather than
 * returning a stand-in: Next does not store a rejected result, keeps serving
 * the last good entry if there is one, and otherwise the exported wrapper
 * degrades. A stand-in returned from inside the cache would be served for up
 * to MARKET_CACHE_SECONDS.
 */

const inFlight = new Map<string, Promise<unknown>>();
let failedReads = 0;

type DatabaseError = { code?: unknown; message?: unknown };

/** PostgREST errors are plain objects; keep the code, drop details and hint. */
class MarketReadError extends Error {
  readonly code: string | null;
  constructor(cause: unknown) {
    const { code, message } = (cause ?? {}) as DatabaseError;
    super(typeof message === "string" ? message : "read failed");
    this.name = "MarketReadError";
    this.code = typeof code === "string" ? code : null;
  }
}

/**
 * Run a database read on behalf of a cache. Pages regenerating at the same
 * moment share one run instead of each starting their own (after a scrape,
 * every product page finds the shared summaries stale at once). A failure is
 * logged once, counted for withEarlyRetry, and rethrown.
 */
function sharedRead<T>(
  key: string,
  failureLabel: string,
  read: () => Promise<T>
): Promise<T> {
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return running;

  const started = read()
    .catch((cause: unknown) => {
      failedReads += 1;
      const error = new MarketReadError(cause);
      logSupabaseError(failureLabel, error);
      throw error;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

// Reading this inside a render caps that page's own ISR period at
// RETRY_SECONDS; unstable_cache has no other way to say so.
const readRetryMarker = unstable_cache(
  async () => true,
  ["market-read-retry"],
  { revalidate: RETRY_SECONDS }
);

/**
 * Await a cached read; if a database read failed meanwhile, whether that
 * rejected or Next quietly served the previous entry, have the page being
 * rendered retry in minutes. Otherwise ISR would keep a page with a gap in it,
 * or with old numbers, for the full period.
 */
async function withEarlyRetry<T>(readCache: () => Promise<T>): Promise<T> {
  const failuresBefore = failedReads;
  try {
    return await readCache();
  } finally {
    if (failedReads !== failuresBefore) {
      // Only a hint about when to retry; it must not replace the result.
      await readRetryMarker().catch(() => {});
    }
  }
}

type FallbackSetStats = Omit<SetAnalyticsRow, "investScore" | "rank">;

/** The API returns at most this many rows, and does not say when it cut some off. */
const API_MAX_ROWS = 1000;

/** UTC date `days` before today, "YYYY-MM-DD": the SQL functions' `current_date - days`. */
function utcDateDaysAgo(days: number): string {
  return new Date(utcMidnightMs() - days * DAY_MS).toISOString().slice(0, 10);
}

/** Keeps the id list in a request's URL at about 1 KB. */
const IDS_PER_REQUEST = 200;

type RecordedPrice = { usd_price: number; recorded_at: string };

/**
 * product_id -> newest recorded price, however old, for the portfolio route
 * handlers (holdings of deactivated products, which the summaries leave out).
 * Reads one row per product. Reference data, so it uses the same
 * anonymous client as the rest of this file. Fails closed: on any error it
 * returns an empty map, which withholds those products' prices instead of
 * trusting products.usd_price.
 */
export async function fetchNewestPricedAtForProducts(
  productIds: number[]
): Promise<Map<number, { recordedAt: string; usdPrice: number | null }>> {
  const newestByProduct = new Map<
    number,
    { recordedAt: string; usdPrice: number | null }
  >();
  const supabase = createMarketDataSupabaseClient();
  for (let i = 0; i < productIds.length; i += IDS_PER_REQUEST) {
    const { data, error } = await supabase
      .from("products")
      .select("id, product_price_history ( usd_price, recorded_at )")
      .in("id", productIds.slice(i, i + IDS_PER_REQUEST))
      .order("recorded_at", {
        referencedTable: "product_price_history",
        ascending: false,
      })
      .limit(1, { referencedTable: "product_price_history" });
    if (error) {
      logSupabaseError("server_price_freshness_failed", error);
      return new Map();
    }
    for (const row of data ?? []) {
      const newest = (row.product_price_history as RecordedPrice[])[0];
      if (newest) {
        newestByProduct.set(row.id as number, {
          recordedAt: newest.recorded_at,
          usdPrice: newest.usd_price,
        });
      }
    }
  }
  return newestByProduct;
}

function getReleaseMs(releaseDate?: string | null) {
  if (!releaseDate) return null;
  const dateKey = releaseDate.split("T")[0].split(" ")[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [year, month, day] = dateKey.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

type DailyPoint = { dateKey: string; price: number };

function buildDailySeries(history: PriceHistoryEntry[]): DailyPoint[] {
  const map = new Map<string, number>();
  for (const entry of history) {
    const dateKey = recordedAtDateKey(entry.recorded_at);
    if (dateKey === null) continue;
    if (!map.has(dateKey)) {
      map.set(dateKey, entry.usd_price);
    }
  }

  return Array.from(map.entries())
    .map(([dateKey, price]) => ({ dateKey, price }))
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

function getVolatility(points: DailyPoint[]) {
  if (points.length < 3) return null;

  const changes: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const previous = points[i - 1].price;
    if (previous === 0) continue;
    changes.push(((points[i].price - previous) / previous) * 100);
  }

  if (changes.length < 2) return null;

  const mean = changes.reduce((sum, value) => sum + value, 0) / changes.length;
  const variance =
    changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    changes.length;

  return Math.sqrt(variance);
}

function getMaxDrawdown(points: DailyPoint[]) {
  if (points.length < 2) return null;
  let peak = points[0].price;
  let maxDrawdown = 0;

  for (const point of points) {
    if (point.price > peak) {
      peak = point.price;
      continue;
    }

    const drawdown = ((point.price - peak) / peak) * 100;
    if (drawdown < maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }

  return Math.abs(maxDrawdown);
}

function getTrendSlope(points: DailyPoint[]) {
  if (points.length < 2) return null;

  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  const n = points.length;

  for (let i = 0; i < n; i += 1) {
    const y = points[i].price;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }

  const denominator = n * sumXX - sumX * sumX;
  if (denominator === 0) return null;

  const slope = (n * sumXY - sumX * sumY) / denominator;
  const meanPrice = sumY / n;
  if (meanPrice === 0) return null;

  return (slope / meanPrice) * 100;
}

function getAverage(values: number[]) {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function getMedian(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function getConsistency(values: number[]) {
  if (values.length === 0) return null;
  return (values.filter((value) => value > 0).length / values.length) * 100;
}

function computeZScore(value: number | null, mean: number, std: number) {
  if (value === null || std === 0) return 0;
  return (value - mean) / std;
}

// 50 products x 367 days is about 1 MB and 60 ms per request.
const SERIES_PRODUCTS_PER_REQUEST = 50;

/**
 * product_id -> its daily prices of the last 366 days, oldest first.
 *
 * Read per product (an embed), not as one long list: the API's row limit then
 * applies to each product's rows, and product_price_history holds at most one
 * per day, so nothing can be cut off. The list form needed 120 pages for a
 * year of history and gave up after 50, which is how months of recent prices
 * went missing (review F146).
 */
async function fetchDailySeries(
  supabase: MarketDataSupabaseClient,
  productIds: number[]
): Promise<Map<number, DailyPoint[]>> {
  const seriesByProduct = new Map<number, DailyPoint[]>();
  for (let i = 0; i < productIds.length; i += SERIES_PRODUCTS_PER_REQUEST) {
    const { data, error } = await supabase
      .from("products")
      .select("id, product_price_history ( usd_price, recorded_at )")
      .in("id", productIds.slice(i, i + SERIES_PRODUCTS_PER_REQUEST))
      // The SQL leaves products that never had a price out of these figures.
      .not("usd_price", "is", null)
      .gte("product_price_history.recorded_at", utcDateDaysAgo(366));
    if (error) throw error;
    for (const row of data ?? []) {
      seriesByProduct.set(
        row.id as number,
        buildDailySeries(row.product_price_history as PriceHistoryEntry[])
      );
    }
  }
  return seriesByProduct;
}

/**
 * What get_set_analytics returns, computed here from the catalog and one year
 * of daily prices. Same windows, gates and weights as the SQL (0028).
 */
async function fetchSetAnalyticsFallback(
  products: Product[]
): Promise<SetAnalyticsRow[]> {
  if (products.length === 0) return [];
  const supabase = createMarketDataSupabaseClient();
  const seriesByProduct = await fetchDailySeries(
    supabase,
    products.map((product) => product.id)
  );
  const start90 = utcDateDaysAgo(90);

  const setMap = new Map<
    string,
    {
      name: string;
      code: string;
      generation: string;
      releaseDate: string | null;
      productCount: number;
      returns30: number[];
      returns90: number[];
      returns365: number[];
      vol90: number[];
      drawdown365: number[];
      trend90: number[];
      trend365: number[];
      pricePerDay: number[];
    }
  >();

  for (const product of products) {
    const set = product.sets;
    if (!set) continue;

    const key = `${set.code || "unknown"}:${set.name || "Unknown Set"}`;
    if (!setMap.has(key)) {
      setMap.set(key, {
        name: set.name || "Unknown Set",
        code: set.code || "N/A",
        generation: set.generations?.name || "Unknown",
        releaseDate: set.release_date || null,
        productCount: 0,
        returns30: [],
        returns90: [],
        returns365: [],
        vol90: [],
        drawdown365: [],
        trend90: [],
        trend365: [],
        pricePerDay: [],
      });
    }

    const entry = setMap.get(key)!;
    entry.productCount += 1;

    // The catalog has already withheld the price and the returns of a product
    // without a current price, so neither reaches the set's averages. Mirrors
    // the gate 0023 puts on get_set_analytics.
    const freshPrice = product.usd_price;
    const ret30 = product.returns?.["1M"] ?? null;
    const ret90 = product.returns?.["3M"] ?? null;
    const ret365 = product.returns?.["1Y"] ?? null;
    if (ret30 !== null) entry.returns30.push(ret30);
    if (ret90 !== null) entry.returns90.push(ret90);
    if (ret365 !== null) entry.returns365.push(ret365);

    // Volatility, drawdown and trend stay ungated — they come from the
    // recorded daily series and remain true descriptions of it however old
    // its last point is. Same split as the SQL.
    const series365 = seriesByProduct.get(product.id) ?? [];
    const series90 = series365.filter((point) => point.dateKey >= start90);
    const volatility90 = getVolatility(series90);
    const maxDrawdown365 = getMaxDrawdown(series365);
    const trend90 = getTrendSlope(series90);
    const trend365 = getTrendSlope(series365);

    if (volatility90 !== null) entry.vol90.push(volatility90);
    if (maxDrawdown365 !== null) entry.drawdown365.push(maxDrawdown365);
    if (trend90 !== null) entry.trend90.push(trend90);
    if (trend365 !== null) entry.trend365.push(trend365);

    const releaseMs = getReleaseMs(set.release_date);
    if (releaseMs !== null && freshPrice !== null && freshPrice > 0) {
      const daysSinceRelease = Math.max(
        0,
        Math.floor((utcMidnightMs() - releaseMs) / DAY_MS)
      );
      if (daysSinceRelease > 0) {
        entry.pricePerDay.push(freshPrice / daysSinceRelease);
      }
    }
  }

  const todayUtcMs = utcMidnightMs();

  const setStats: FallbackSetStats[] = Array.from(setMap.entries()).map(
    ([key, entry]) => {
      const releaseMs = getReleaseMs(entry.releaseDate);
      const daysSinceRelease =
        releaseMs === null
          ? null
          : Math.max(0, Math.floor((todayUtcMs - releaseMs) / DAY_MS));

      const avg30 = getAverage(entry.returns30);
      const avg90 = getAverage(entry.returns90);
      const avg365 = getAverage(entry.returns365);

      return {
        key,
        name: entry.name,
        code: entry.code,
        generation: entry.generation,
        releaseDate: entry.releaseDate,
        daysSinceRelease,
        productCount: entry.productCount,
        avg30,
        avg90,
        avg365,
        median30: getMedian(entry.returns30),
        median90: getMedian(entry.returns90),
        median365: getMedian(entry.returns365),
        consistency90: getConsistency(entry.returns90),
        consistency365: getConsistency(entry.returns365),
        volatility90: getAverage(entry.vol90),
        maxDrawdown365: getAverage(entry.drawdown365),
        trend90: getAverage(entry.trend90),
        trend365: getAverage(entry.trend365),
        pricePerDay: getAverage(entry.pricePerDay),
        momentumScore:
          avg90 !== null || avg30 !== null || avg365 !== null
            ? (avg90 ?? 0) * 0.5 + (avg30 ?? 0) * 0.3 + (avg365 ?? 0) * 0.2
            : null,
      };
    }
  );

  const metrics = {
    avg30: { mean: 0, std: 0 },
    avg90: { mean: 0, std: 0 },
    avg365: { mean: 0, std: 0 },
    consistency90: { mean: 0, std: 0 },
    consistency365: { mean: 0, std: 0 },
    trend90: { mean: 0, std: 0 },
    trend365: { mean: 0, std: 0 },
    volatility90: { mean: 0, std: 0 },
    maxDrawdown365: { mean: 0, std: 0 },
  };

  (Object.keys(metrics) as Array<keyof typeof metrics>).forEach((key) => {
    const values = setStats
      .map((set) => set[key])
      .filter((value): value is number => value !== null);

    if (values.length === 0) return;

    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance =
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
      values.length;
    metrics[key] = { mean, std: Math.sqrt(variance) };
  });

  const scored = setStats
    .map((set) => {
      // Mirrors the guard 0023 puts on invest_score: with every return
      // average withheld, computeZScore turns each of them into a 0 —
      // "exactly market average" — and the set would be scored and ranked on
      // the two ungated series metrics alone, landing in the stats page's top
      // sets with no current price behind it.
      if (set.avg30 === null && set.avg90 === null && set.avg365 === null) {
        return { ...set, investScore: null };
      }

      const investScore =
        computeZScore(set.avg30, metrics.avg30.mean, metrics.avg30.std) * 0.2 +
        computeZScore(set.avg90, metrics.avg90.mean, metrics.avg90.std) * 0.4 +
        computeZScore(set.avg365, metrics.avg365.mean, metrics.avg365.std) * 0.2 +
        computeZScore(
          set.consistency90,
          metrics.consistency90.mean,
          metrics.consistency90.std
        ) * 0.15 +
        computeZScore(
          set.consistency365,
          metrics.consistency365.mean,
          metrics.consistency365.std
        ) * 0.1 +
        computeZScore(set.trend90, metrics.trend90.mean, metrics.trend90.std) * 0.1 +
        computeZScore(set.trend365, metrics.trend365.mean, metrics.trend365.std) * 0.05 -
        computeZScore(
          set.volatility90,
          metrics.volatility90.mean,
          metrics.volatility90.std
        ) * 0.2 -
        computeZScore(
          set.maxDrawdown365,
          metrics.maxDrawdown365.mean,
          metrics.maxDrawdown365.std
        ) * 0.15;

      return {
        ...set,
        investScore,
      };
    })
    // Unscored sets sort last and are left unranked, so "no rank" stays a
    // statement the output actually makes rather than position 64.
    .sort((a, b) => {
      if (a.investScore === null && b.investScore === null) return 0;
      if (a.investScore === null) return 1;
      if (b.investScore === null) return -1;
      return b.investScore - a.investScore;
    })
    .reduce<Array<SetAnalyticsRow>>((rows, set) => {
      rows.push({
        ...set,
        rank: set.investScore === null ? null : rows.length + 1,
      });
      return rows;
    }, []);

  return scored;
}

export type ProductListingsSnapshot = {
  active_listings: number | null;
  total_quantity_available: number | null;
  lowest_listing_price: number | null;
  snapshot_date: string | null;
};

export type ProductDetail = {
  product: Product;
  history: PriceHistoryEntry[];
  salesHistory: SalesHistoryEntry[];
  listings: ProductListingsSnapshot | null;
  siblings: Product[];
};

/*
 * The per-product queries behind /product/[id], cached per product id. They
 * deliberately do NOT read the market summaries: this runs inside
 * unstable_cache, where a nested cached read is never served from cache.
 *
 * Two caches, so a failed sales query cannot take the price chart with it.
 * Each rejects when its query fails, so the failure is not cached and the last
 * good entry stays (N04). Every query returns at most one row per product and
 * day (or day and week), well under the API's row limit.
 */

async function fetchProductPriceHistory(
  productId: number
): Promise<PriceHistoryEntry[]> {
  return sharedRead(`history:${productId}`, "server_product_history_failed", async () => {
    const { data, error } = await createMarketDataSupabaseClient()
      .from("product_price_history")
      .select("product_id, usd_price, recorded_at")
      .eq("product_id", productId)
      .gte("recorded_at", utcDateDaysAgo(367))
      .order("recorded_at", { ascending: true });
    if (error) throw error;
    return groupHistoryRowsByProduct(data || [])[productId] || [];
  });
}

type ProductMarketRows = {
  salesHistory: SalesHistoryEntry[];
  listings: ProductListingsSnapshot | null;
};

/** The sales and listings tables may not exist yet pre-migration. */
function isMissingTable(error: { code?: string }): boolean {
  return error.code === "42P01" || error.code === "PGRST205";
}

async function fetchProductMarketRows(
  productId: number
): Promise<ProductMarketRows> {
  return sharedRead(`sales:${productId}`, "server_product_sales_history_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const [
      { data: salesRows, error: salesError },
      { data: listingsRows, error: listingsError },
    ] = await Promise.all([
      // Both 'day' and 'week' granularities.
      supabase
        .from("product_sales_history")
        .select(
          "bucket_date, granularity, quantity_sold, transaction_count, low_sale_price, high_sale_price, market_price"
        )
        .eq("product_id", productId)
        .gte("bucket_date", utcDateDaysAgo(400))
        .order("bucket_date", { ascending: true }),
      supabase
        .from("product_listings_history")
        .select(
          "active_listings, total_quantity_available, lowest_listing_price, snapshot_date"
        )
        .eq("product_id", productId)
        .order("snapshot_date", { ascending: false })
        .limit(1),
    ]);

    for (const error of [salesError, listingsError]) {
      if (error && !isMissingTable(error)) throw error;
      if (error) logSupabaseError("server_product_sales_table_missing", error);
    }

    const row = listingsRows?.[0];
    return {
      salesHistory: (salesRows || []) as SalesHistoryEntry[],
      listings: row
        ? {
            active_listings: row.active_listings ?? null,
            total_quantity_available: row.total_quantity_available ?? null,
            lowest_listing_price: row.lowest_listing_price ?? null,
            snapshot_date: row.snapshot_date ?? null,
          }
        : null,
    };
  });
}

async function loadProductDetail(
  productId: number
): Promise<ProductDetail | null> {
  const allProducts = await getCachedMarketProductSummaries();
  const summary = allProducts.find((p) => p.id === productId);
  if (!summary) return null;

  const [history, { salesHistory, listings }] = await Promise.all([
    getCachedProductPriceHistory(productId),
    getCachedProductMarketRows(productId),
  ]);

  // This page has the product's own price history in hand, so it decides
  // freshness from the newest recorded_at directly rather than trusting the
  // summaries RPC to have been migrated — the same reason isListingsSnapshotFresh
  // guards the listings query below instead of relying on the volume RPC.
  // History is fetched 367 days back, so a product last priced before that
  // window has an empty history and is correctly treated as unpriced.
  const newestRecordedAt = getLatestPriceRecordedAt(history);
  const priceRecordedAt = newestRecordedAt ?? summary.price_recorded_at;

  // Deliberately NOT compared against the newest history row's VALUE here,
  // though the SQL and the fallbacks both do that. `summary` and `history`
  // come from two different cache entries. Both carry the market-products tag
  // and are refreshed together by the scraper hook, but the time limit can
  // expire one before the other, so for a while after a scrape the summary may
  // lag the history. Comparing them would then withhold the price AND every
  // return for a healthy product until the next refresh.
  //
  // The check belongs where both values are read in one snapshot, which is
  // migration 0023: post-0023 the RPC has already made it. The timestamp check
  // below is safe across the skew: a fresher recorded_at only makes it more
  // permissive, and a price a few hours old is well inside a 14-day tolerance.
  const guardedDetail = resolvePrice(summary.usd_price, {
    kind: "timestamp",
    recordedAt: priceRecordedAt,
  });
  const product: Product = {
    ...summary,
    usd_price: guardedDetail.usdPrice,
    price_recorded_at: priceRecordedAt,
    // The verdict reached here is stricter than the RPC's, so the returns
    // that came with the summary have to be re-judged against it too.
    // Otherwise this page prints "No current price" above six numeric
    // returns — and priceReturn30d feeds the Market Pulse signal, which
    // could still award "Demand surge" to a product nobody can price.
    returns: derivedFromPrice(guardedDetail, () => summary.returns ?? null),
  };

  // Siblings share the same set. Match on set id when present, falling back to
  // code so products from the cached summaries still group correctly.
  const setKey = product.sets?.id ?? product.sets?.code;
  const siblings =
    setKey === undefined || setKey === null
      ? []
      : allProducts.filter(
          (p) =>
            p.id !== productId &&
            (p.sets?.id ?? p.sets?.code) === setKey
        );

  return { product, history, salesHistory, listings, siblings };
}

async function fetchLatestExchangeRate(): Promise<ExchangeRateSnapshot> {
  return sharedRead("exchange-rate", "server_exchange_rate_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const { data, error } = await supabase
      .from("exchange_rates")
      .select("usd_to_cad, recorded_at")
      .order("recorded_at", { ascending: false })
      .limit(1)
      .single();

    if (error) throw error;
    const rate = data?.usd_to_cad;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
      throw new Error("exchange_rates returned no usable usd_to_cad");
    }

    return {
      rate,
      date: data.recorded_at ?? null,
    };
  });
}

/**
 * The six returns of get_market_product_returns (migration 0028): the anchor
 * is the newest price recorded before UTC date `today - before`, and on or
 * after `today - notBefore` (null: however old). Older anchors give no return.
 */
const RETURN_ANCHORS = [
  { key: "1D", alias: "anchor_1d", before: 0, notBefore: null },
  { key: "7D", alias: "anchor_7d", before: 6, notBefore: 14 },
  { key: "1M", alias: "anchor_30d", before: 29, notBefore: 37 },
  { key: "3M", alias: "anchor_90d", before: 89, notBefore: 104 },
  { key: "6M", alias: "anchor_180d", before: 179, notBefore: 194 },
  { key: "1Y", alias: "anchor_365d", before: 364, notBefore: 379 },
] as const satisfies ReadonlyArray<{
  key: keyof ProductReturnMetrics;
  alias: string;
  before: number;
  notBefore: number | null;
}>;

type AnchorAlias = "newest" | (typeof RETURN_ANCHORS)[number]["alias"];
type CatalogRow = {
  id: number;
  usd_price: number | null;
} & Record<AnchorAlias, RecordedPrice[]>;

async function fetchCatalogRows(
  supabase: MarketDataSupabaseClient
): Promise<CatalogRow[]> {
  const rows: CatalogRow[] = [];
  for (;;) {
    const embeds = ["newest", ...RETURN_ANCHORS.map(({ alias }) => alias)]
      .map((alias) => `${alias}:product_price_history ( usd_price, recorded_at )`)
      .join(", ");
    let query = supabase
      .from("products")
      .select(
        `id, usd_price, last_updated, url, image_url, variant, sku,
         sets ( id, name, code, era_number, release_date, generation_id, expansion_type, generations ( id, name ) ),
         product_types ( id, name, label ),
         ${embeds}`
      )
      .eq("active", true)
      .order("recorded_at", { referencedTable: "newest", ascending: false })
      .limit(1, { referencedTable: "newest" });
    for (const { alias, before, notBefore } of RETURN_ANCHORS) {
      query = query
        .lt(`${alias}.recorded_at`, utcDateDaysAgo(before))
        .order("recorded_at", { referencedTable: alias, ascending: false })
        .limit(1, { referencedTable: alias });
      if (notBefore !== null) {
        query = query.gte(`${alias}.recorded_at`, utcDateDaysAgo(notBefore));
      }
    }
    const { data, error } = await query
      .order("last_updated", { ascending: false })
      .order("id", { ascending: true })
      .range(rows.length, rows.length + API_MAX_ROWS - 1);
    if (error) throw error;
    const page = (data ?? []) as unknown as CatalogRow[];
    rows.push(...page);
    if (page.length < API_MAX_ROWS) return rows;
  }
}

/**
 * What get_market_product_summaries returns, read from the tables: the newest
 * price of each product and its six return anchors, one indexed lookup each,
 * seven rows per product in a single request. It used to page through a year
 * of everybody's history, more than its page cap allowed, so the newest months
 * were cut off and most returns came back blank (review F146).
 */
async function fetchProductsWithFallbackReturns(): Promise<Product[]> {
  const rows = await fetchCatalogRows(createMarketDataSupabaseClient());

  return rows.map((row) => {
    const { newest, anchor_1d, anchor_7d, anchor_30d, anchor_90d, anchor_180d, anchor_365d, ...item } = row;
    const anchors = { anchor_1d, anchor_7d, anchor_30d, anchor_90d, anchor_180d, anchor_365d };
    const [product] = mapProductsQueryResultToProducts([item]);

    // Mirrors the gate in migration 0023: the value must be recent AND must
    // still equal the history row that dates it. products.usd_price and the
    // history row are two independent writes in main.py, so a failed update
    // leaves the cached value behind its own timestamp, and a timestamp-only
    // check would publish one event's value under another's date.
    const guarded = resolvePrice(
      product.usd_price,
      newest[0] === undefined
        ? { kind: "timestamp", recordedAt: null }
        : {
            kind: "snapshot",
            recordedAt: newest[0].recorded_at,
            recordedPrice: newest[0].usd_price,
          }
    );
    return {
      ...product,
      url: product.url ?? "",
      last_updated: product.last_updated ?? "",
      usd_price: guarded.usdPrice,
      price_recorded_at: guarded.priceRecordedAt,
      // Withheld with the price: every return is measured from it.
      returns: derivedFromPrice(guarded, () => {
        const price = guarded.usdPrice as number;
        const returns = {} as ProductReturnMetrics;
        for (const { key, alias } of RETURN_ANCHORS) {
          const past = anchors[alias][0]?.usd_price;
          returns[key] = past > 0 ? ((price - past) / past) * 100 : null;
        }
        return returns;
      }),
    };
  });
}

/**
 * The catalog with returns. Falls back inside the cached function, unlike the
 * other reads: the fallback gives the same numbers, so it is safe to keep.
 */
async function fetchMarketProductSummaries(): Promise<Product[]> {
  return sharedRead("summaries", "server_market_products_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const { data, error } = await supabase.rpc("get_market_product_summaries");

    if (!error && data) {
      const rows = data as MarketSummaryRow[];
      if (rows.length >= API_MAX_ROWS) {
        logCaughtError(
          "market_summaries_row_limit_reached",
          new Error(`Got ${rows.length} products; any beyond that are missing.`)
        );
      }
      return rows.map(mapMarketSummaryRowToProduct);
    }

    logSupabaseError("server_market_summaries_failed", error);
    return fetchProductsWithFallbackReturns();
  });
}

/**
 * Per-product sales-volume metrics keyed by product_id — the server-side twin
 * of fetchVolumeMetrics in clientMarketData. Shipping this in the rendered HTML
 * means market/catalog pages never have to round-trip for it after hydration.
 * Errors, including the RPC not existing yet, reject; getCachedVolumeMetrics
 * degrades them to an empty record without caching it.
 */
async function fetchVolumeMetrics(): Promise<
  Record<number, ProductVolumeMetrics>
> {
  return sharedRead("volume", "server_volume_metrics_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const { data, error } = await supabase.rpc(
      "get_market_product_volume_metrics"
    );
    if (error) throw error;

    const byProduct: Record<number, ProductVolumeMetrics> = {};
    for (const row of (data || []) as ProductVolumeMetrics[]) {
      byProduct[row.product_id] = row;
    }
    return byProduct;
  });
}

/** get_set_analytics mapped to SetAnalyticsRow. Rejects on error (not cached). */
async function fetchSetAnalyticsFromRpc(): Promise<SetAnalyticsRow[]> {
  return sharedRead("set-analytics", "server_set_analytics_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const { data, error } = await supabase.rpc("get_set_analytics");
    if (error) throw error;

    return ((data || []) as any[]).map((row) => ({
    key: row.key,
    name: row.name,
    code: row.code,
    generation: row.generation,
    releaseDate: row.release_date ?? null,
    daysSinceRelease: row.days_since_release ?? null,
    productCount: row.product_count,
    avg30: row.avg30 ?? null,
    avg90: row.avg90 ?? null,
    avg365: row.avg365 ?? null,
    median30: row.median30 ?? null,
    median90: row.median90 ?? null,
    median365: row.median365 ?? null,
    consistency90: row.consistency90 ?? null,
    consistency365: row.consistency365 ?? null,
    volatility90: row.volatility90 ?? null,
    maxDrawdown365: row.max_drawdown365 ?? null,
    trend90: row.trend90 ?? null,
    trend365: row.trend365 ?? null,
    pricePerDay: row.price_per_day ?? null,
    momentumScore: row.momentum_score ?? null,
    investScore: row.invest_score ?? null,
    rank: row.rank ?? null,
    }));
  });
}

const getCachedExchangeRateSnapshot = unstable_cache(
  fetchLatestExchangeRate,
  ["exchange-rate"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.exchangeRate],
  }
);

/**
 * Latest USD to CAD rate. On a failed read with nothing cached returns the
 * hard-coded fallback with `date: null`, uncached. Callers treat
 * `date === null` as "this is the fallback, not a real rate".
 */
export async function getCachedExchangeRate(): Promise<ExchangeRateSnapshot> {
  try {
    return await withEarlyRetry(getCachedExchangeRateSnapshot);
  } catch {
    return { rate: DEFAULT_EXCHANGE_RATE, date: null };
  }
}

const getCachedSummaries = unstable_cache(
  fetchMarketProductSummaries,
  ["market-product-summaries"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/** The whole catalog, with current prices and returns. Rejects when neither the RPC nor the tables could be read and nothing is cached. */
export async function getCachedMarketProductSummaries(): Promise<Product[]> {
  return withEarlyRetry(getCachedSummaries);
}

const getCachedVolumeMetricsRecord = unstable_cache(
  fetchVolumeMetrics,
  ["market-volume-metrics"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/** Volume metrics keyed by product_id; {} (uncached) when the RPC fails and nothing is cached. */
export async function getCachedVolumeMetrics(): Promise<
  Record<number, ProductVolumeMetrics>
> {
  try {
    return await withEarlyRetry(getCachedVolumeMetricsRecord);
  } catch {
    return {};
  }
}

const getCachedSetAnalyticsFromRpc = unstable_cache(
  fetchSetAnalyticsFromRpc,
  ["set-analytics"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.setAnalytics],
  }
);

/**
 * Set analytics from the RPC; on an RPC error with nothing cached, computed
 * here from the cached summaries. That runs outside any unstable_cache
 * callback, so its getCachedMarketProductSummaries read is a real cache read.
 * It is not cached itself: it only runs while the RPC is failing, and then
 * only when /stats or /analytics regenerates.
 */
export async function getCachedSetAnalytics(): Promise<SetAnalyticsRow[]> {
  try {
    return await withEarlyRetry(getCachedSetAnalyticsFromRpc);
  } catch {
    const products = await getCachedMarketProductSummaries();
    return sharedRead(
      "set-analytics-fallback",
      "server_set_analytics_fallback_failed",
      () => fetchSetAnalyticsFallback(products)
    );
  }
}

// New keys, not "product-detail": the cached value's shape changed, and
// entries written by the previous code must never be read as rows.
const getCachedProductPriceHistoryRows = unstable_cache(
  fetchProductPriceHistory,
  ["product-detail-rows"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/** One product's last year of prices; [] (uncached) when the query fails and nothing is cached. */
async function getCachedProductPriceHistory(
  productId: number
): Promise<PriceHistoryEntry[]> {
  try {
    return await withEarlyRetry(() => getCachedProductPriceHistoryRows(productId));
  } catch {
    return [];
  }
}

const getCachedProductSalesRows = unstable_cache(
  fetchProductMarketRows,
  ["product-detail-sales"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/** One product's sales and listings; empty (uncached) when the queries fail and nothing is cached. */
async function getCachedProductMarketRows(
  productId: number
): Promise<ProductMarketRows> {
  try {
    return await withEarlyRetry(() => getCachedProductSalesRows(productId));
  } catch {
    return { salesHistory: [], listings: null };
  }
}

/**
 * Everything /product/[id] renders. Composes cached reads (the catalog
 * summaries and this product's own rows) in a plain function, never one
 * inside the other. React's cache() dedupes the generateMetadata and page
 * calls within one render; across renders the page itself is ISR.
 */
export const getCachedProductDetail = cache(loadProductDetail);

