"use client";

import {
  ChartTimeframe,
  PriceHistoryEntry,
  Product,
  ProductVolumeMetrics,
} from "../components/ProductPrices/types";
import {
  getDaysForTimeframe,
  getHistoryRowLimit,
  getHistoryStartDate,
  groupHistoryRowsByProduct,
  mapMarketSummaryRowToProduct,
  mapProductsQueryResultToProducts,
  MarketSummaryRow,
} from "./marketData";
import { PRICE_STALENESS_TOLERANCE_DAYS, utcMidnightMs } from "./marketPulse";
import { figuresLoadedAt } from "./pageAge";
import { resolvePrice } from "./priceGuard";
import { logCaughtError } from "./logger";
import { getSupabase } from "./supabaseLoader";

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

/**
 * Whether an answer to a request sent at `askedAt` may be used again. Not when
 * the page has taken newer figures since then (FreshFigures.tsx): a chart would
 * end on another price than the card around it shows.
 */
const isFresh = (askedAt: number): boolean =>
  Date.now() - askedAt < CLIENT_CACHE_TTL_MS && askedAt >= figuresLoadedAt();

let marketProductsCache: Product[] | null = null;
let marketProductsCachedAt = 0;
let marketProductsPromise: Promise<Product[]> | null = null;

const productHistoryCache = new Map<
  number,
  { daysLoaded: number; history: PriceHistoryEntry[]; askedAt: number }
>();
const historiesOnTheWay = new Map<
  string,
  { request: Promise<PriceHistoryEntry[]>; askedAt: number }
>();

let volumeMetricsCache: Record<number, ProductVolumeMetrics> | null = null;
let volumeMetricsCachedAt = 0;
let volumeMetricsPromise: Promise<Record<number, ProductVolumeMetrics>> | null = null;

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
 * Pass productIds to scope it; omit for the whole active catalog. Rejects when
 * it cannot read all of it: no answer does not mean that there is no price.
 */
export type NewestPricedAt = { recordedAt: string; usdPrice: number | null };

export async function fetchNewestPricedAtClient(
  productIds?: number[]
): Promise<Map<number, NewestPricedAt>> {
  const newestByProduct = new Map<number, NewestPricedAt>();
  if (productIds && productIds.length === 0) return newestByProduct;

  const supabase = await getSupabase();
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

    if (error) throw error;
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

  throw new Error("Freshness window exceeded the page cap; verdicts would be wrong.");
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
  if (marketProductsCache && isFresh(marketProductsCachedAt)) {
    return marketProductsCache;
  }

  if (marketProductsPromise) {
    return marketProductsPromise;
  }

  const askedAt = Date.now();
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
        marketProductsCachedAt = askedAt;
        return fallbackProducts;
      }

      const products = ((data || []) as MarketSummaryRow[]).map(
        mapMarketSummaryRowToProduct
      );
      marketProductsCache = products;
      marketProductsCachedAt = askedAt;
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
 * row per product per UTC day, so one product contributes at most
 * getHistoryRowLimit rows. Chunks are sized so a chunk fits one page; the page
 * loop is a safety net, not the plan.
 */
const HISTORY_BATCH_WINDOW_MS = 100;
const HISTORY_PAGE_SIZE = 1000;
const HISTORY_MAX_PAGES = 10;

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

function historyIdsPerRequest(timeframe: ChartTimeframe): number {
  // 7D: 62, 1M: 25, 3M: 9, 6M: 5, 1Y: 2.
  return Math.max(1, Math.floor(HISTORY_PAGE_SIZE / getHistoryRowLimit(timeframe)));
}

function readFreshHistory(
  productId: number,
  requestedDays: number
): PriceHistoryEntry[] | null {
  const cached = productHistoryCache.get(productId);
  if (
    cached &&
    cached.daysLoaded >= requestedDays &&
    isFresh(cached.askedAt)
  ) {
    return cached.history;
  }
  return null;
}

function storeHistory(
  productId: number,
  requestedDays: number,
  history: PriceHistoryEntry[],
  askedAt: number
): void {
  const current = productHistoryCache.get(productId);
  // Never replace a fresher, wider range with a narrower one.
  if (
    !current ||
    current.daysLoaded < requestedDays ||
    !isFresh(current.askedAt)
  ) {
    productHistoryCache.set(productId, {
      daysLoaded: requestedDays,
      history,
      askedAt,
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
  const askedAt = Date.now();
  const batches = Array.from(pendingHistoryByTimeframe.entries());
  pendingHistoryByTimeframe.clear();

  for (const [timeframe, waiters] of batches) {
    const requestedDays = getDaysForTimeframe(timeframe);
    const ids = Array.from(waiters.keys());
    const chunkSize = historyIdsPerRequest(timeframe);

    for (let start = 0; start < ids.length; start += chunkSize) {
      const chunk = ids.slice(start, start + chunkSize);
      queryHistoryChunk(chunk, timeframe)
        .then((historyByProduct) => {
          for (const productId of chunk) {
            // A product with no rows is a real, empty history (e.g. id 442),
            // not a failure: cache it so it is not refetched forever.
            const history = historyByProduct[productId] ?? [];
            storeHistory(productId, requestedDays, history, askedAt);
            waiters.get(productId)?.resolve(history);
          }
        })
        .catch((error: unknown) => {
          // Only this chunk fails. A failed query caches nothing, so a retry
          // refetches. .catch (not a second .then argument) also settles the
          // waiters if the success handler above throws, so no card can be
          // left "Loading chart…" forever; rejecting an already resolved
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
  const onTheWay = historiesOnTheWay.get(cacheKey);
  // One that was sent before the page took newer figures brings the old ones.
  const isWaiting = pendingHistoryByTimeframe.get(timeframe)?.has(productId);
  if (onTheWay && (isWaiting || onTheWay.askedAt >= figuresLoadedAt())) {
    return onTheWay.request;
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

  historiesOnTheWay.set(cacheKey, { request, askedAt: Date.now() });
  const forget = () => {
    if (historiesOnTheWay.get(cacheKey)?.request === request) historiesOnTheWay.delete(cacheKey);
  };
  // Handles the rejection on this derived chain only; callers still see it.
  request.then(forget, forget);
  return request;
}

/**
 * Per-product sales-volume metrics from the get_market_product_volume_metrics
 * RPC, reused like the market products. Rejects when they cannot be read, and
 * keeps nothing then: the next call asks again.
 */
export async function fetchVolumeMetrics(): Promise<Record<number, ProductVolumeMetrics>> {
  if (volumeMetricsCache && isFresh(volumeMetricsCachedAt)) {
    return volumeMetricsCache;
  }

  const askedAt = Date.now();
  volumeMetricsPromise ??= (async () => {
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase.rpc(
        "get_market_product_volume_metrics"
      );
      if (error) throw error;

      const byProduct: Record<number, ProductVolumeMetrics> = {};
      for (const row of (data || []) as ProductVolumeMetrics[]) {
        byProduct[row.product_id] = row;
      }
      volumeMetricsCache = byProduct;
      volumeMetricsCachedAt = askedAt;
      return byProduct;
    } finally {
      volumeMetricsPromise = null;
    }
  })();

  return volumeMetricsPromise;
}
