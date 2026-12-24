"use client";

import {
  ChartTimeframe,
  PriceHistoryEntry,
  Product,
  ProductVolumeMetrics,
  SalesHistoryEntry,
} from "../components/ProductPrices/types";
import {
  getDaysForTimeframe,
  getHistoryStartDate,
  groupHistoryRowsByProduct,
  mapMarketSummaryRowToProduct,
  mapProductsQueryResultToProducts,
  MarketSummaryRow,
} from "./marketData";
import { PRICE_STALENESS_TOLERANCE_DAYS, utcMidnightMs } from "./marketPulse";
import { resolvePrice } from "./priceGuard";
import { logCaughtError, logSupabaseError } from "./logger";
import { getSupabase, getSupabaseOrNull } from "./supabaseLoader";

/**
 * How long a fetched market-products array may be reused.
 *
 * It used to be reused for the whole browser session. That was tolerable when
 * every consumer just displayed a price, but these products now carry a
 * freshness verdict decided at fetch time: usd_price is already nulled, or
 * not, according to how old price_recorded_at was when the RPC ran. A
 * long-lived tab therefore kept computing box NAV — and its buy/hold/avoid
 * verdict — from a price that had since changed or crossed the 14-day cutoff,
 * with no way to notice. An hour is well inside the scraper's 4-hour
 * cadence, so a long-lived tab picks up each scrape within the hour; the
 * server side refreshes on the scraper's revalidate hook (serverMarketData.ts).
 */
const MARKET_PRODUCTS_TTL_MS = 60 * 60 * 1000;

/**
 * Every other session cache ages on the same clock.
 *
 * Giving only the products cache a TTL made the caches disagree: after the
 * hour, a remount fetched the refreshed price while the price history behind
 * the chart was still whatever had been loaded on first visit. The card would
 * show the new price and the chart would forward-fill an older endpoint, with
 * no way to tell which was current. They refresh together or the page
 * contradicts itself.
 */
const CLIENT_CACHE_TTL_MS = MARKET_PRODUCTS_TTL_MS;

let marketProductsCache: Product[] | null = null;
let marketProductsCachedAt = 0;
let marketProductsPromise: Promise<Product[]> | null = null;

const productHistoryCache = new Map<
  number,
  { daysLoaded: number; history: PriceHistoryEntry[]; fetchedAt: number }
>();
const productHistoryPromiseCache = new Map<string, Promise<PriceHistoryEntry[]>>();

let volumeMetricsCache: Record<number, ProductVolumeMetrics> | null = null;
let volumeMetricsCachedAt = 0;
let volumeMetricsPromise: Promise<Record<number, ProductVolumeMetrics>> | null = null;

const salesHistoryCache = new Map<
  number,
  { daysLoaded: number; sales: SalesHistoryEntry[]; fetchedAt: number }
>();
const salesHistoryPromiseCache = new Map<string, Promise<SalesHistoryEntry[]>>();

function isMissingRpc(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.message?.includes("Could not find the function") ||
    error.message?.includes("does not exist") ||
    false
  );
}

const FRESHNESS_PAGE_SIZE = 1000;
const FRESHNESS_MAX_PAGES = 30;

/**
 * product_id -> newest recorded_at inside the staleness tolerance. Products
 * absent from the map have no current price.
 *
 * Paged, because PostgREST caps a response at 1000 rows and the whole-catalog
 * form of this query wants roughly 306 products x 14 days. Unpaged it would
 * return the first thousand and leave every other product looking stale —
 * which is the failure this guard exists to avoid, arrived at from the other
 * direction. Ordering breaks ties on id so a row cannot repeat or vanish
 * across a page boundary.
 *
 * Carries the row's PRICE as well as its date. products.usd_price and the
 * history row are two independent writes in main.py, so a failed update leaves
 * the cached value behind its own timestamp; approving it on the timestamp
 * alone publishes one event's value under another's date. Migration 0023
 * compares both, and these compatibility paths have to make the same check or
 * they are a weaker guard wearing the same name.
 *
 * Pass productIds to scope it; omit for the whole active catalog.
 */
export type NewestPricedAt = { recordedAt: string; usdPrice: number | null };

export async function fetchNewestPricedAtClient(
  productIds?: number[]
): Promise<Map<number, NewestPricedAt>> {
  const newestByProduct = new Map<number, NewestPricedAt>();
  if (productIds && productIds.length === 0) return newestByProduct;

  const supabase = await getSupabaseOrNull("client_price_freshness_failed");
  // Same fail-closed answer as a query error below.
  if (!supabase) return new Map();

  const windowStart = new Date(
    utcMidnightMs() - PRICE_STALENESS_TOLERANCE_DAYS * 24 * 60 * 60 * 1000
  )
    .toISOString()
    .split("T")[0];

  for (let page = 0; page < FRESHNESS_MAX_PAGES; page++) {
    const from = page * FRESHNESS_PAGE_SIZE;
    let query = supabase
      .from("product_price_history")
      .select("product_id, recorded_at, usd_price")
      .gte("recorded_at", windowStart);
    if (productIds) query = query.in("product_id", productIds);

    const { data, error } = await query
      .order("recorded_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + FRESHNESS_PAGE_SIZE - 1);

    if (error) {
      // Fail closed: a partial read would mark real products stale, so throw
      // away what we have rather than publish a verdict built on half the data.
      logSupabaseError("client_price_freshness_failed", error);
      return new Map();
    }
    if (!data || data.length === 0) return newestByProduct;

    for (const row of data as Array<{
      product_id: number;
      recorded_at: string;
      usd_price: number | null;
    }>) {
      const current = newestByProduct.get(row.product_id);
      if (current === undefined || row.recorded_at > current.recordedAt) {
        newestByProduct.set(row.product_id, {
          recordedAt: row.recorded_at,
          usdPrice: row.usd_price,
        });
      }
    }

    if (data.length < FRESHNESS_PAGE_SIZE) return newestByProduct;
  }

  logCaughtError(
    "client_price_freshness_page_cap_reached",
    new Error("Freshness window exceeded the page cap; verdicts may be wrong.")
  );
  return newestByProduct;
}

/**
 * Used when the summaries RPC is missing. It reads the products table
 * directly, so nothing has applied the freshness guard for it — and unlike
 * mapMarketSummaryRowToProduct, which passes a price through when the RPC
 * predates migration 0023 because there is genuinely no signal to judge by,
 * here the signal is one query away. Its server-side twin,
 * fetchProductsWithFallbackReturns, is guarded; this one was the last read
 * path in the frontend that rendered raw products.usd_price.
 */
async function fetchProductsFallback(): Promise<Product[]> {
  const supabase = await getSupabase();
  const [{ data, error }, newestPricedAt] = await Promise.all([
    supabase
      .from("products")
      .select(
        `id, usd_price, last_updated, url, image_url, variant, sku,
         sets ( id, name, code, release_date, generation_id, expansion_type, generations!inner ( id, name ) ),
         product_types ( id, name, label )`
      )
      .eq("active", true)
      .order("last_updated", { ascending: false }),
    fetchNewestPricedAtClient(),
  ]);

  if (error) {
    throw error;
  }

  return mapProductsQueryResultToProducts(data || []).map((product) => {
    const newest = newestPricedAt.get(product.id);
    // Both halves come from the same tolerance-window read, so the value can
    // be compared as well as the date.
    const guarded = resolvePrice(
      product.usd_price,
      newest === undefined
        ? { kind: "timestamp", recordedAt: null }
        : {
            kind: "snapshot",
            recordedAt: newest.recordedAt,
            recordedPrice: newest.usdPrice,
          }
    );
    return {
      ...product,
      usd_price: guarded.usdPrice,
      // This read only covers the tolerance window, so a product missing from
      // it has an unknown last price date (undefined), not "never" (null).
      price_recorded_at: guarded.priceRecordedAt ?? undefined,
    };
  });
}

export async function fetchMarketProductsClient(): Promise<Product[]> {
  if (
    marketProductsCache &&
    Date.now() - marketProductsCachedAt < MARKET_PRODUCTS_TTL_MS
  ) {
    return marketProductsCache;
  }

  if (marketProductsPromise) {
    return marketProductsPromise;
  }

  marketProductsPromise = (async () => {
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase.rpc("get_market_product_summaries");
      if (error) {
        if (!isMissingRpc(error)) {
          throw error;
        }
        const fallbackProducts = await fetchProductsFallback();
        marketProductsCache = fallbackProducts;
        marketProductsCachedAt = Date.now();
        return fallbackProducts;
      }

      const products = ((data || []) as MarketSummaryRow[]).map(
        mapMarketSummaryRowToProduct
      );
      marketProductsCache = products;
      marketProductsCachedAt = Date.now();
      return products;
    } finally {
      marketProductsPromise = null;
    }
  })();

  return marketProductsPromise;
}

/**
 * Price history is read in batches (F070).
 *
 * Cards ask for their history one at a time as they scroll into view. Each
 * ask used to be its own PostgREST request, about 306 for one scroll of
 * /prices. Asks made within HISTORY_BATCH_WINDOW_MS are now collected and
 * answered with `.in("product_id", ids)` queries.
 *
 * Chunking: PostgREST silently truncates a response at the API "Max rows"
 * setting (1000 on this project), with no error. The unique index
 * product_price_history_product_day_uidx (migration 0003) allows at most one
 * row per product per UTC day. getHistoryStartDate reaches back days + 2
 * LOCAL days and converts local midnight to a UTC date, so depending on the
 * viewer's time zone the window spans up to requestedDays + 4 UTC dates, i.e.
 * one product contributes at most requestedDays + 4 rows. Chunks are sized so
 * a chunk fits one page; the page loop is a safety net, not the plan.
 */
const HISTORY_BATCH_WINDOW_MS = 100;
const HISTORY_PAGE_SIZE = 1000;
const HISTORY_MAX_PAGES = 10;
// Upper bound on rows per product beyond requestedDays (see above).
const HISTORY_EXTRA_DAYS = 4;

type HistoryRow = { product_id: number; usd_price: number; recorded_at: string };

type HistoryWaiter = {
  resolve: (history: PriceHistoryEntry[]) => void;
  reject: (error: unknown) => void;
};

// timeframe -> productId -> the one waiter for that product+timeframe. There
// is exactly one per key because productHistoryPromiseCache dedupes callers.
const pendingHistoryByTimeframe = new Map<
  ChartTimeframe,
  Map<number, HistoryWaiter>
>();
let historyFlushTimer: ReturnType<typeof setTimeout> | null = null;

function historyIdsPerRequest(requestedDays: number): number {
  // 7D: 90, 1M: 29, 3M: 10, 6M: 5, 1Y: 2.
  return Math.max(
    1,
    Math.floor(HISTORY_PAGE_SIZE / (requestedDays + HISTORY_EXTRA_DAYS))
  );
}

function readFreshHistory(
  productId: number,
  requestedDays: number
): PriceHistoryEntry[] | null {
  const cached = productHistoryCache.get(productId);
  if (
    cached &&
    cached.daysLoaded >= requestedDays &&
    Date.now() - cached.fetchedAt < CLIENT_CACHE_TTL_MS
  ) {
    return cached.history;
  }
  return null;
}

function storeHistory(
  productId: number,
  requestedDays: number,
  history: PriceHistoryEntry[]
): void {
  const current = productHistoryCache.get(productId);
  // Never replace a fresher, wider range with a narrower one.
  if (
    !current ||
    current.daysLoaded < requestedDays ||
    Date.now() - current.fetchedAt >= CLIENT_CACHE_TTL_MS
  ) {
    productHistoryCache.set(productId, {
      daysLoaded: requestedDays,
      history,
      fetchedAt: Date.now(),
    });
  }
}

async function queryHistoryChunk(
  productIds: number[],
  timeframe: ChartTimeframe
): Promise<Record<number, PriceHistoryEntry[]>> {
  const supabase = await getSupabase();
  const startDate = getHistoryStartDate(timeframe);
  const rows: HistoryRow[] = [];

  for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
    const from = page * HISTORY_PAGE_SIZE;
    const { data, error } = await supabase
      .from("product_price_history")
      .select("product_id, usd_price, recorded_at")
      .in("product_id", productIds)
      .gte("recorded_at", startDate)
      // Total order so a row cannot repeat or vanish across a page boundary.
      .order("product_id", { ascending: true })
      .order("recorded_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + HISTORY_PAGE_SIZE - 1);

    if (error) {
      throw error;
    }

    const pageRows = (data || []) as HistoryRow[];
    rows.push(...pageRows);
    if (pageRows.length < HISTORY_PAGE_SIZE) {
      return groupHistoryRowsByProduct(rows);
    }
  }

  logCaughtError(
    "product_history_page_cap_reached",
    new Error("Price history chunk exceeded the page cap; charts may be truncated.")
  );
  return groupHistoryRowsByProduct(rows);
}

function flushHistoryQueue(): void {
  historyFlushTimer = null;
  const batches = Array.from(pendingHistoryByTimeframe.entries());
  pendingHistoryByTimeframe.clear();

  for (const [timeframe, waiters] of batches) {
    const requestedDays = getDaysForTimeframe(timeframe);
    const ids = Array.from(waiters.keys());
    const chunkSize = historyIdsPerRequest(requestedDays);

    for (let start = 0; start < ids.length; start += chunkSize) {
      const chunk = ids.slice(start, start + chunkSize);
      queryHistoryChunk(chunk, timeframe)
        .then((historyByProduct) => {
          for (const productId of chunk) {
            // A product with no rows is a real, empty history (e.g. id 442),
            // not a failure: cache it so it is not refetched forever.
            const history = historyByProduct[productId] ?? [];
            storeHistory(productId, requestedDays, history);
            waiters.get(productId)?.resolve(history);
          }
        })
        .catch((error: unknown) => {
          // Only this chunk fails. A failed query caches nothing, so a retry
          // refetches. .catch (not a second .then argument) also settles the
          // waiters if the success handler above throws, so no card can be
          // left "Loading chart..." forever; rejecting an already resolved
          // promise is a no-op.
          for (const productId of chunk) {
            waiters.get(productId)?.reject(error);
          }
        });
    }
  }
}

/**
 * History for one product, at least `timeframe` wide. Served from the session
 * cache when fresh; otherwise queued and fetched with every other product
 * requested in the same HISTORY_BATCH_WINDOW_MS window. Rejects when its
 * chunk's query fails.
 */
export function fetchProductHistoryClient(
  productId: number,
  timeframe: ChartTimeframe
): Promise<PriceHistoryEntry[]> {
  const requestedDays = getDaysForTimeframe(timeframe);
  const cached = readFreshHistory(productId, requestedDays);
  if (cached) {
    return Promise.resolve(cached);
  }

  const cacheKey = `${productId}:${timeframe}`;
  const inFlight = productHistoryPromiseCache.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const request = new Promise<PriceHistoryEntry[]>((resolve, reject) => {
    let waiters = pendingHistoryByTimeframe.get(timeframe);
    if (!waiters) {
      waiters = new Map();
      pendingHistoryByTimeframe.set(timeframe, waiters);
    }
    waiters.set(productId, { resolve, reject });
    if (historyFlushTimer === null) {
      historyFlushTimer = setTimeout(flushHistoryQueue, HISTORY_BATCH_WINDOW_MS);
    }
  });

  productHistoryPromiseCache.set(cacheKey, request);
  const forget = () => {
    productHistoryPromiseCache.delete(cacheKey);
  };
  // Handles the rejection on this derived chain only; callers still see it.
  request.then(forget, forget);
  return request;
}

/**
 * Fetch per-product sales-volume metrics via the
 * get_market_product_volume_metrics RPC. The result is cached for the
 * session (mirrors the market-products cache); errors — including the
 * RPC not existing yet — degrade to an empty record.
 */
export async function fetchVolumeMetrics(): Promise<Record<number, ProductVolumeMetrics>> {
  if (
    volumeMetricsCache &&
    Date.now() - volumeMetricsCachedAt < CLIENT_CACHE_TTL_MS
  ) {
    return volumeMetricsCache;
  }

  if (volumeMetricsPromise) {
    return volumeMetricsPromise;
  }

  volumeMetricsPromise = (async () => {
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase.rpc(
        "get_market_product_volume_metrics"
      );
      if (error) {
        logSupabaseError("volume_metrics_load_failed", error);
        volumeMetricsCache = {};
        volumeMetricsCachedAt = Date.now();
        return volumeMetricsCache;
      }

      const byProduct: Record<number, ProductVolumeMetrics> = {};
      for (const row of (data || []) as ProductVolumeMetrics[]) {
        byProduct[row.product_id] = row;
      }
      volumeMetricsCache = byProduct;
      volumeMetricsCachedAt = Date.now();
      return byProduct;
    } catch (error) {
      logCaughtError("volume_metrics_load_failed", error);
      volumeMetricsCache = {};
      volumeMetricsCachedAt = Date.now();
      return volumeMetricsCache;
    } finally {
      volumeMetricsPromise = null;
    }
  })();

  return volumeMetricsPromise;
}

/**
 * Fetch sales history (both 'day' and 'week' granularities) for one product,
 * covering at least the requested number of days back from today. Cached per
 * product with the same daysLoaded short-circuit as price history; errors
 * degrade to an empty array.
 */
export async function fetchSalesHistory(
  productId: number,
  days: number
): Promise<SalesHistoryEntry[]> {
  const cached = salesHistoryCache.get(productId);
  if (
    cached &&
    cached.daysLoaded >= days &&
    Date.now() - cached.fetchedAt < CLIENT_CACHE_TTL_MS
  ) {
    return cached.sales;
  }

  const cacheKey = `${productId}:${days}`;
  const inFlight = salesHistoryPromiseCache.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const fetchPromise = (async () => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
    const yyyy = start.getFullYear();
    const mm = String(start.getMonth() + 1).padStart(2, "0");
    const dd = String(start.getDate()).padStart(2, "0");
    const startDate = `${yyyy}-${mm}-${dd}`;

    let sales: SalesHistoryEntry[] = [];
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase
        .from("product_sales_history")
        .select(
          "bucket_date, granularity, quantity_sold, transaction_count, low_sale_price, high_sale_price, market_price"
        )
        .eq("product_id", productId)
        .gte("bucket_date", startDate)
        .order("bucket_date", { ascending: true });

      if (error) {
        logSupabaseError("sales_history_load_failed", error);
      } else {
        sales = (data || []) as SalesHistoryEntry[];
      }
    } catch (error) {
      logCaughtError("sales_history_load_failed", error);
    }

    const currentCache = salesHistoryCache.get(productId);
    if (
      !currentCache ||
      currentCache.daysLoaded < days ||
      Date.now() - currentCache.fetchedAt >= CLIENT_CACHE_TTL_MS
    ) {
      salesHistoryCache.set(productId, {
        daysLoaded: days,
        sales,
        fetchedAt: Date.now(),
      });
    }
    return sales;
  })();

  salesHistoryPromiseCache.set(cacheKey, fetchPromise);

  try {
    return await fetchPromise;
  } finally {
    salesHistoryPromiseCache.delete(cacheKey);
  }
}
