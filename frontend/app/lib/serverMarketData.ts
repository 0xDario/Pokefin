import "server-only";

import { cache } from "react";
import { unstable_cache } from "next/cache";
import {
  PriceHistoryEntry,
  Product,
  ProductReturnMetrics,
  MarketHistoryMetrics,
  ProductVolumeMetrics,
  SalesHistoryEntry,
} from "../components/ProductPrices/types";
import { sortProducts } from "../components/ProductPrices/utils/sorting";
import {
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
import { MARKET_CACHE_SECONDS } from "./cachePeriod";
import { CACHE_TAGS } from "./cacheTags";
import {
  EXCHANGE_RATE_MAX_AGE_BUSINESS_DAYS,
  isExchangeRateStale,
  toExchangeRateSnapshot,
  type ExchangeRateSnapshot,
} from "./currency";
import {
  DAY_MS,
  RETURN_WINDOW_DAYS,
  SET_FALLBACK_LONG_WINDOW_DAYS,
  SET_FALLBACK_SHORT_WINDOW_DAYS,
  daysSinceUtcMs,
  getHistoryMetrics,
  getRangePrices,
  maxDrawdownPercent,
  perDay,
  percentChange,
  rangePoints,
  recordedDayKey,
  releaseDateUtcMs,
  returnAnchorToleranceDays,
  toDailyPoints,
  volatilityPercent,
  type DailyPoint,
} from "./marketMath";
import {
  createMarketDataSupabaseClient,
  isDatabasePaused,
  NOT_ASKED,
  type MarketDataSupabaseClient,
} from "./marketDatabase";
import { derivedFromPrice, historyUpToPrice, resolvePrice } from "./priceGuard";
import { logCaughtError, logSupabaseError } from "./logger";
import { currentRead } from "./server/currentRead";

/** How soon a page that had to render without some of its data tries again. */
const RETRY_SECONDS = 5 * 60;
/**
 * The same when the database was not even asked, during a pause (PAUSE_MS). It
 * may be well again by now, and there may be new prices already.
 */
const RETRY_AFTER_PAUSE_SECONDS = 60;

/*
 * Never call one of the cached functions at the bottom of this file from
 * inside the callback of another. Next.js skips the cache for a nested
 * unstable_cache call and always runs the callback
 * (isNestedUnstableCache in next/dist/server/web/spec-extension/unstable-cache.js).
 * fetchProductDetail used to call getCachedMarketProductSummaries from inside
 * getCachedProductDetail, so every product-page cache miss re-ran
 * get_market_product_summaries: about 300 extra RPC calls an hour in
 * production (review F143, F151). Compose cached reads in plain async
 * functions instead, as getCachedProductDetail does.
 *
 * A function passed to unstable_cache throws on a failed read rather than
 * returning a stand-in: Next does not store a rejected result, keeps serving
 * the last good entry if there is one, and otherwise the exported wrapper
 * degrades. A stand-in returned from inside the cache would be served for up
 * to MARKET_CACHE_SECONDS.
 */

const inFlight = new Map<string, Promise<unknown>>();
let failedReads = 0;
/** Those that failed only because of a pause. */
let skippedReads = 0;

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
 * logged once, counted for readForPage, and rethrown.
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
      const error = new MarketReadError(cause);
      if (error.message.includes(NOT_ASKED)) skippedReads += 1;
      else failedReads += 1;
      logSupabaseError(failureLabel, error);
      throw error;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

// Reading one of these inside a render caps that page's own ISR period at its
// own period; unstable_cache has no other way to say so. The tag lets the page be
// dropped when the database is well again (api/refresh).
const readRetryMarker = unstable_cache(
  async () => true,
  ["market-read-retry"],
  { revalidate: RETRY_SECONDS, tags: [CACHE_TAGS.incompletePages] }
);
const readRetryAfterPauseMarker = unstable_cache(
  async () => true,
  ["market-read-retry-after-pause"],
  { revalidate: RETRY_AFTER_PAUSE_SECONDS, tags: [CACHE_TAGS.incompletePages] }
);

// Reading this inside a render puts the market-pages tag on that page and on
// nothing else. expireMarketData.ts expires that tag, so the next request renders
// the page anew, while the market data itself is only marked stale and stays
// available for when the database fails. cache(): once per render is enough.
const markMarketPage = cache(
  unstable_cache(async () => true, ["market-page"], {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketPages],
  })
);

/**
 * Every cached read below goes through here.
 *
 * Marks the page being rendered as one that shows market data. And if a
 * database read failed meanwhile, whether that rejected or Next quietly served
 * the previous entry, has that page retry in minutes. Otherwise ISR would keep
 * a page with a gap in it, or with old numbers, for the full period.
 */
async function readForPage<T>(readCache: () => Promise<T>): Promise<T> {
  // Both markers are only hints about the page; neither may replace the result.
  await markMarketPage().catch(() => {});
  const failedBefore = failedReads;
  const skippedBefore = skippedReads;
  try {
    return await readCache();
  } finally {
    if (failedReads !== failedBefore) await readRetryMarker().catch(() => {});
    if (skippedReads !== skippedBefore) await readRetryAfterPauseMarker().catch(() => {});
  }
}

const tablesFirst = new Set<string>();

/**
 * Reads the tables when the database function fails. Not during a
 * pause: nothing is asked then for a while (PAUSE_MS), and the older copy is
 * shown at once. The next time the tables go first, or a function that is
 * always too slow would leave the site with old figures for good.
 */
async function withFallback<T>(
  key: string,
  callFunction: () => Promise<T>,
  readTables: () => Promise<T>
): Promise<T> {
  // During the pause the tables cannot be read either, so they keep their turn.
  if ((await isDatabasePaused()) || !tablesFirst.delete(key)) {
    try {
      return await callFunction();
    } catch (error) {
      if (await isDatabasePaused()) {
        tablesFirst.add(key);
        throw error;
      }
    }
  }
  return readTables();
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
 * anonymous client as the rest of this file. Rejects on any error: no answer
 * does not mean that these products have no price.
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
      throw new MarketReadError(error);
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

function computeZScore(value: number, mean: number, std: number) {
  return std === 0 ? 0 : (value - mean) / std;
}

/**
 * Weighted average of the values that exist: a missing one is left out and the
 * other weights make up for it, instead of counting it as 0. Null when none do.
 */
function weightedAverage(entries: ReadonlyArray<readonly [value: number | null, weight: number]>) {
  let sum = 0;
  let weights = 0;
  for (const [value, weight] of entries) {
    if (value === null) continue;
    sum += value * weight;
    weights += weight;
  }
  return weights === 0 ? null : sum / weights;
}

/** Weights of the Invest Score, on each metric's z-score. The same as get_set_analytics (0055). */
const INVEST_SCORE_WEIGHTS = {
  avg30: 0.2,
  avg90: 0.4,
  avg365: 0.2,
  consistency90: 0.15,
  consistency365: 0.1,
  trend90: 0.1,
  trend365: 0.05,
  volatility90: -0.2,
  maxDrawdown365: -0.15,
} as const;
type ScoredMetric = keyof typeof INVEST_SCORE_WEIGHTS;
const SCORED_METRICS = Object.keys(INVEST_SCORE_WEIGHTS) as ScoredMetric[];

/** Reads from here give a 1Y range (marketMath.rangePoints) its starting price, wherever that is. */
const YEAR_RANGE_DAYS = RETURN_WINDOW_DAYS["1Y"] + returnAnchorToleranceDays(RETURN_WINDOW_DAYS["1Y"]);

// 50 products x 380 days is about 1 MB and 60 ms per request.
const SERIES_PRODUCTS_PER_REQUEST = 50;

/**
 * product_id -> its daily prices of a 1Y range, oldest first.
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
      .gte("product_price_history.recorded_at", utcDateDaysAgo(YEAR_RANGE_DAYS));
    if (error) throw error;
    for (const row of data ?? []) {
      seriesByProduct.set(
        row.id as number,
        rangePoints(
          toDailyPoints(row.product_price_history as RecordedPrice[]),
          SET_FALLBACK_LONG_WINDOW_DAYS
        ).points
      );
    }
  }
  return seriesByProduct;
}

/**
 * What get_set_analytics returns, computed here from the catalog and one year
 * of daily prices. Same windows, gates and weights as the SQL (0054, 0055).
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
  const start90 = utcDateDaysAgo(SET_FALLBACK_SHORT_WINDOW_DAYS);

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
    // Daily, not annualised: this stands in for get_set_analytics, whose SQL
    // is stddev_pop of daily percent changes, and /stats labels it "daily".
    const volatility90 = volatilityPercent(
      series90.map((point) => point.price),
      "daily"
    );
    const maxDrawdown365 = maxDrawdownPercent(series365.map((point) => point.price));
    const trend90 = getTrendSlope(series90);
    const trend365 = getTrendSlope(series365);

    if (volatility90 !== null) entry.vol90.push(volatility90);
    if (maxDrawdown365 !== null) entry.drawdown365.push(maxDrawdown365);
    if (trend90 !== null) entry.trend90.push(trend90);
    if (trend365 !== null) entry.trend365.push(trend365);

    if (freshPrice !== null && freshPrice > 0) {
      const pricePerDay = perDay(
        freshPrice,
        daysSinceUtcMs(releaseDateUtcMs(set.release_date))
      );
      if (pricePerDay !== null) entry.pricePerDay.push(pricePerDay);
    }
  }

  const setStats: FallbackSetStats[] = Array.from(setMap.entries()).map(
    ([key, entry]) => {
      const daysSinceRelease = daysSinceUtcMs(releaseDateUtcMs(entry.releaseDate));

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
        momentumScore: weightedAverage([
          [avg90, 0.5],
          [avg30, 0.3],
          [avg365, 0.2],
        ]),
      };
    }
  );

  const averages = new Map(
    SCORED_METRICS.map((key) => {
      const values = setStats
        .map((set) => set[key])
        .filter((value): value is number => value !== null);
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
      return [key, { mean, std: Math.sqrt(variance) }] as const;
    })
  );

  const scored = setStats
    .map((set) => {
      // Mirrors the guard 0023 puts on invest_score: a set without a single
      // return has no current price behind it, and must not be ranked on the
      // ungated series metrics (volatility, drawdown, trend) alone.
      if (set.avg30 === null && set.avg90 === null && set.avg365 === null) {
        return { ...set, investScore: null };
      }

      let score = 0;
      let used = 0;
      let all = 0;
      for (const key of SCORED_METRICS) {
        const weight = INVEST_SCORE_WEIGHTS[key];
        all += Math.abs(weight);
        const value = set[key];
        if (value === null) continue;
        const { mean, std } = averages.get(key)!;
        score += computeZScore(value, mean, std) * weight;
        used += Math.abs(weight);
      }
      // A missing metric is left out and the others count for more. Taken as
      // 0 it would mean "exactly average".
      return { ...set, investScore: (score * all) / used };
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
  /** A 1Y range up to the product's price, oldest first. Null when it could not be read, which is not the same as empty. */
  history: PriceHistoryEntry[] | null;
  /** The first price ever recorded. */
  firstPrice: PriceHistoryEntry | null;
  /** Null when the sales and listings could not be read. */
  salesHistory: SalesHistoryEntry[] | null;
  listings: ProductListingsSnapshot | null;
  /** The other products of the set, in the order of /prices. */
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

type ProductPriceRows = {
  /** A 1Y range, oldest first. */
  history: PriceHistoryEntry[];
  /** The first price ever recorded, for growth since then. */
  firstPrice: PriceHistoryEntry | null;
};

async function fetchProductPriceHistory(
  productId: number
): Promise<ProductPriceRows> {
  return sharedRead(`history:${productId}`, "server_product_history_failed", async () => {
    const prices = () =>
      createMarketDataSupabaseClient()
        .from("product_price_history")
        .select("product_id, usd_price, recorded_at")
        .eq("product_id", productId)
        .order("recorded_at", { ascending: true });
    const [year, first] = await Promise.all([
      prices().gte("recorded_at", utcDateDaysAgo(YEAR_RANGE_DAYS)),
      prices().limit(1),
    ]);
    if (year.error || first.error) throw year.error ?? first.error;
    return {
      history: groupHistoryRowsByProduct(year.data || [])[productId] || [],
      firstPrice: groupHistoryRowsByProduct(first.data || [])[productId]?.[0] ?? null,
    };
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

  const [prices, market] = await Promise.all([
    getCachedProductPriceHistory(productId),
    getCachedProductMarketRows(productId),
  ]);
  const history = prices?.history ?? null;

  // This page has the product's own price history in hand, so it decides
  // freshness from the newest recorded_at directly rather than trusting the
  // summaries RPC to have been migrated — the same reason isListingsSnapshotFresh
  // guards the listings query below instead of relying on the volume RPC.
  // History is fetched about a year back, so a product last priced before that
  // window has an empty history and is correctly treated as unpriced.
  const newestRecordedAt = getLatestPriceRecordedAt(history);
  const priceRecordedAt = newestRecordedAt ?? summary.price_recorded_at;

  // Deliberately NOT compared against the newest history row's VALUE here,
  // though the SQL and the fallbacks both do that. `summary` and `history`
  // come from two different cache entries. Both carry the market-products tag
  // and are refreshed together (expireMarketData.ts), but the time limit can
  // expire one before the other, so for a while after a scrape the summary may
  // lag the history. Comparing them would then withhold the price AND every
  // return for a healthy product until the next refresh.
  //
  // The check belongs where both values are read in one snapshot, which is
  // migration 0023: post-0023 the RPC has already made it. The timestamp check
  // below is safe across the skew: a fresher recorded_at only makes it more
  // permissive, and a price a few hours old is well inside a 14-day tolerance.
  // What the page draws and measures from the history is cut instead, so that
  // it ends with the price it stands beside (historyUpToPrice).
  const guardedDetail = resolvePrice(summary.usd_price, {
    kind: "timestamp",
    recordedAt: priceRecordedAt,
  });
  const product: Product = {
    ...summary,
    usd_price: guardedDetail.usdPrice,
    // A price goes with its own date, not with the one of a newer reading.
    price_recorded_at:
      (guardedDetail.hasCurrentPrice ? summary.price_recorded_at : null) ?? priceRecordedAt,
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
      : sortProducts(
          allProducts.filter(
            (p) =>
              p.id !== productId &&
              (p.sets?.id ?? p.sets?.code) === setKey
          ),
          "release_date",
          "desc"
        );

  return {
    product,
    history: history && historyUpToPrice(history, product),
    firstPrice: prices?.firstPrice ?? null,
    salesHistory: market?.salesHistory ?? null,
    listings: market?.listings ?? null,
    siblings,
  };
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
    const snapshot = toExchangeRateSnapshot(data);
    if (isExchangeRateStale(snapshot.date)) {
      // Reported, not refused: the site shows the date beside the rate.
      logCaughtError(
        "exchange_rate_stale",
        new Error(
          `Newest exchange_rates row is ${snapshot.date}, more than ${EXCHANGE_RATE_MAX_AGE_BUSINESS_DAYS} business days old`
        )
      );
    }
    return snapshot;
  });
}

/**
 * The six returns of get_market_product_returns (migration 0054): the anchor
 * is the newest price recorded before UTC date `today - before`, and on or
 * after `today - notBefore`. Older anchors give no return, and neither does a
 * current price from before `today - before`, which would be its own anchor.
 */
const RETURN_ANCHORS = [
  { key: "1D", alias: "anchor_1d", before: 0, notBefore: 1 },
  { key: "7D", alias: "anchor_7d", before: 6, notBefore: 14 },
  { key: "1M", alias: "anchor_30d", before: 29, notBefore: 37 },
  { key: "3M", alias: "anchor_90d", before: 89, notBefore: 104 },
  { key: "6M", alias: "anchor_180d", before: 179, notBefore: 194 },
  { key: "1Y", alias: "anchor_365d", before: 364, notBefore: 379 },
] as const satisfies ReadonlyArray<{
  key: keyof ProductReturnMetrics;
  alias: string;
  before: number;
  notBefore: number;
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
        .gte(`${alias}.recorded_at`, utcDateDaysAgo(notBefore))
        .order("recorded_at", { referencedTable: alias, ascending: false })
        .limit(1, { referencedTable: alias });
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
        const priceDay = recordedDayKey(guarded.priceRecordedAt) ?? "";
        const returns = {} as ProductReturnMetrics;
        for (const { key, alias, before } of RETURN_ANCHORS) {
          const past = priceDay >= utcDateDaysAgo(before) ? anchors[alias][0]?.usd_price : undefined;
          returns[key] = past === undefined ? null : percentChange(past, price);
        }
        return returns;
      }),
    };
  });
}

/**
 * The catalog with returns. Falls back inside the cached function: when a
 * refresh fails there, Next hands out the previous entry without an error, and
 * a fallback around the cached function would never run. The tables give the
 * same numbers, so they are safe to keep.
 */
async function fetchMarketProductSummaries(): Promise<Product[]> {
  return sharedRead("summaries", "server_market_products_failed", () =>
    withFallback("summaries", fetchSummariesFromRpc, fetchProductsWithFallbackReturns)
  );
}

async function fetchSummariesFromRpc(): Promise<Product[]> {
  const supabase = createMarketDataSupabaseClient();
  const { data, error } = await supabase.rpc("get_market_product_summaries");
  if (error || !data) {
    logSupabaseError("server_market_summaries_failed", error);
    throw error ?? new Error("no summaries");
  }

  const rows = data as MarketSummaryRow[];
  if (rows.length >= API_MAX_ROWS) {
    logCaughtError(
      "market_summaries_row_limit_reached",
      new Error(`Got ${rows.length} products; any beyond that are missing.`)
    );
  }
  return rows.map(mapMarketSummaryRowToProduct);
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

/**
 * A product's history figures up to its newest price, and up to the one before
 * it: during a run the catalog still has that one (see historyUpToPrice). A
 * product gets one price a day, so the two are never more than that apart,
 * unless the catalog could not be read for days.
 */
type HistoryMetricsRecord = {
  /** Of the newest price. */
  recorded_at: string;
  metrics: MarketHistoryMetrics;
  before: MarketHistoryMetrics;
};

/**
 * product_id -> CAGR, max drawdown, volatility and the prices of the last 7
 * days, from the same rows the product page reads. No SQL function returns
 * them. Reads a year of daily prices, SERIES_PRODUCTS_PER_REQUEST products at a
 * time, one request after the other: seven requests per scrape, and only
 * /market asks. A product without prices is left out.
 */
async function fetchHistoryMetrics(): Promise<Record<number, HistoryMetricsRecord>> {
  return sharedRead("history-metrics", "server_history_metrics_failed", async () => {
    const supabase = createMarketDataSupabaseClient();
    const records: Record<number, HistoryMetricsRecord> = {};
    for (let from = 0; ; from += SERIES_PRODUCTS_PER_REQUEST) {
      const { data, error } = await supabase
        .from("products")
        .select(
          "id, year:product_price_history ( usd_price, recorded_at ), first:product_price_history ( usd_price, recorded_at )"
        )
        .eq("active", true)
        .gte("year.recorded_at", utcDateDaysAgo(YEAR_RANGE_DAYS))
        .order("recorded_at", { referencedTable: "year", ascending: true })
        .order("recorded_at", { referencedTable: "first", ascending: true })
        .limit(1, { referencedTable: "first" })
        .order("id", { ascending: true })
        .range(from, from + SERIES_PRODUCTS_PER_REQUEST - 1);
      if (error) throw error;
      const page = data ?? [];
      for (const row of page) {
        const year = row.year as RecordedPrice[];
        const newest = year.at(-1);
        if (!newest) continue;
        const measure = (history: RecordedPrice[]): MarketHistoryMetrics => ({
          ...getHistoryMetrics(history, (row.first as RecordedPrice[])[0]),
          last7Days: getRangePrices(history, RETURN_WINDOW_DAYS["7D"]),
        });
        records[row.id as number] = {
          recorded_at: newest.recorded_at,
          metrics: measure(year),
          before: measure(year.slice(0, -1)),
        };
      }
      if (page.length < SERIES_PRODUCTS_PER_REQUEST) return records;
    }
  });
}

/**
 * The set figures. Falls back inside the cached function, like the catalog. The
 * tables need the catalog too, and read it anew: a cached one would be nested.
 */
async function fetchSetAnalytics(): Promise<SetAnalyticsRow[]> {
  return sharedRead("set-analytics", "server_set_analytics_failed", () =>
    withFallback("set-analytics", fetchSetAnalyticsFromRpc, async () =>
      fetchSetAnalyticsFallback(await fetchMarketProductSummaries())
    )
  );
}

/** get_set_analytics mapped to SetAnalyticsRow. Rejects on error. */
async function fetchSetAnalyticsFromRpc(): Promise<SetAnalyticsRow[]> {
  const supabase = createMarketDataSupabaseClient();
  const { data, error } = await supabase.rpc("get_set_analytics");
  if (error) {
    logSupabaseError("server_set_analytics_rpc_failed", error);
    throw error;
  }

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
 * Latest USD to CAD rate, read once in the root layout. On a failed read the
 * last cached rate (with its date), or null when nothing is cached. Never an
 * invented rate. Pages take the rate from useCurrency(), not from here.
 */
export async function getCachedExchangeRate(): Promise<ExchangeRateSnapshot | null> {
  try {
    return await readForPage(getCachedExchangeRateSnapshot);
  } catch {
    return null;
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
  return readForPage(getCachedSummaries);
}

/** The same for route handlers: never older than the last scrape, unless the database does not answer. */
export const getCurrentMarketProductSummaries = currentRead(
  "current-market-product-summaries",
  fetchMarketProductSummaries,
  getCachedSummaries
);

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
    return await readForPage(getCachedVolumeMetricsRecord);
  } catch {
    return {};
  }
}

// A new key whenever the cached value's shape changes: entries written by the
// previous code must never be read as the new shape.
const getCachedHistoryMetricsRecord = unstable_cache(
  fetchHistoryMetrics,
  ["market-history-metrics-3"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/**
 * CAGR, max drawdown, volatility and the last 7 days' prices keyed by
 * product_id, each up to the price that `products` has; {} (uncached) when the
 * read fails and nothing is cached.
 */
export async function getCachedHistoryMetrics(
  products: Product[]
): Promise<Record<number, MarketHistoryMetrics>> {
  const byProduct: Record<number, MarketHistoryMetrics> = {};
  try {
    const records = await readForPage(getCachedHistoryMetricsRecord);
    for (const product of products) {
      const record = records[product.id];
      if (!record) continue;
      const isShown = historyUpToPrice([record], product).length > 0;
      byProduct[product.id] = isShown ? record.metrics : record.before;
    }
  } catch {
    // No figures, and the page tries again soon.
  }
  return byProduct;
}

const getCachedSetAnalyticsRows = unstable_cache(
  fetchSetAnalytics,
  ["set-analytics"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.setAnalytics],
  }
);

/** The figures of every set. Rejects when neither the RPC nor the tables could be read and nothing is cached. */
export async function getCachedSetAnalytics(): Promise<SetAnalyticsRow[]> {
  return readForPage(getCachedSetAnalyticsRows);
}

const getCachedProductPriceHistoryRows = unstable_cache(
  fetchProductPriceHistory,
  ["product-detail-rows-2"],
  {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.marketProducts],
  }
);

/** One product's last year of prices and its first one; null (uncached) when the query fails and nothing is cached. */
async function getCachedProductPriceHistory(
  productId: number
): Promise<ProductPriceRows | null> {
  try {
    return await readForPage(() => getCachedProductPriceHistoryRows(productId));
  } catch {
    return null;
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

/** One product's sales and listings; null (uncached) when the queries fail and nothing is cached. */
async function getCachedProductMarketRows(
  productId: number
): Promise<ProductMarketRows | null> {
  try {
    return await readForPage(() => getCachedProductSalesRows(productId));
  } catch {
    return null;
  }
}

/**
 * Everything /product/[id] renders. Composes cached reads (the catalog
 * summaries and this product's own rows) in a plain function, never one
 * inside the other. React's cache() dedupes the generateMetadata and page
 * calls within one render; across renders the page itself is ISR.
 */
export const getCachedProductDetail = cache(loadProductDetail);

