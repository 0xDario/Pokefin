/** @jest-environment node */
jest.mock("server-only", () => ({}));

const rpcMock = jest.fn();
const fromMock = jest.fn();
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: rpcMock, from: fromMock }),
}));
jest.mock("../logger", () => ({
  logSupabaseError: jest.fn(),
  logCaughtError: jest.fn(),
  logWarning: jest.fn(),
}));

const mockIsPaused = jest.fn(() => false);
jest.mock("../marketDatabase", () => ({
  ...jest.requireActual("../marketDatabase"),
  isDatabasePaused: () => mockIsPaused(),
}));

type CacheOptions = { revalidate?: number; tags?: string[] };
jest.mock("next/cache", () => {
  const registry: Array<{ keyParts: string[]; options: CacheOptions }> = [];
  const nested: string[] = [];
  const reads: string[] = [];
  const store = new Map<string, unknown>();
  const stale = new Set<string>();
  // Like Next, tells a nested call by async context, not by timing: two cached
  // reads may run side by side.
  const { AsyncLocalStorage } = jest.requireActual("node:async_hooks");
  const insideCallback = new AsyncLocalStorage();
  return {
    __registry: registry,
    __nested: nested,
    __reads: reads,
    __store: store,
    // Next: a stale entry whose refresh fails keeps being served.
    __stale: stale,
    unstable_cache:
      (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[], options: CacheOptions) => {
        registry.push({ keyParts, options });
        return async (...args: unknown[]) => {
          const key = `${keyParts.join(",")}:${JSON.stringify(args)}`;
          if (insideCallback.getStore()) {
            nested.push(keyParts.join(",")); // Next would skip the cache here
          } else if (store.has(key) && !stale.has(keyParts.join(","))) {
            reads.push(keyParts.join(","));
            return store.get(key);
          }
          try {
            const value = await insideCallback.run(true, () => fn(...args));
            store.set(key, value); // only resolved values are stored
            reads.push(keyParts.join(","));
            return value;
          } catch (error) {
            if (store.has(key)) return store.get(key);
            throw error;
          }
        };
      },
  };
});

import {
  getCachedExchangeRate,
  getCachedHistoryMetrics,
  getCachedMarketProductSummaries,
  getCachedProductDetail,
  getCachedSetAnalytics,
  getCachedVolumeMetrics,
  getCurrentMarketProductSummaries,
} from "../serverMarketData";
import { SCRAPE_REVALIDATED_TAGS } from "../cacheTags";
import { getHistoryMetrics } from "../marketMath";
import { NOT_ASKED } from "../marketDatabase";

const nextCache = jest.requireMock("next/cache") as {
  __registry: Array<{ keyParts: string[]; options: CacheOptions }>;
  __nested: string[];
  __reads: string[];
  __store: Map<string, unknown>;
  __stale: Set<string>;
};

type Result = { data: unknown; error: unknown };
/** A PostgREST builder stand-in: every method chains, awaiting resolves `result`. */
function query(result: Result) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "not", "gte", "lt", "order", "range", "limit", "single"]) {
    chain[method] = () => chain;
  }
  chain.then = (onFulfilled: (r: Result) => unknown, onRejected?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return chain;
}

/** A MarketSummaryRow. Every product is in set 1, so they are siblings. */
function summaryRow(id: number) {
  return {
    id,
    usd_price: 10,
    url: `https://example.com/${id}`,
    price_recorded_at: new Date().toISOString().split("T")[0] + "T09:00:00",
    last_updated: "2026-09-25T04:00:00",
    variant: null,
    image_url: null,
    sku: `SKU-${id}`,
    set_id: 1,
    set_name: "Set",
    set_code: "S",
    set_release_date: "2024-01-01",
    set_expansion_type: null,
    generation_id: 1,
    generation_name: "Gen",
    product_type_id: 1,
    product_type_name: "booster_pack",
    product_type_label: "Booster Pack",
    return_1d: null,
    return_7d: null,
    return_30d: null,
    return_90d: null,
    return_180d: null,
    return_365d: null,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  nextCache.__store.clear();
  nextCache.__stale.clear();
  nextCache.__nested.length = 0;
  nextCache.__reads.length = 0;
  // Default: a healthy database. Every case overrides only what it tests.
  // Without this default rpc() returns undefined, the destructure in
  // fetchMarketProductSummaries throws, and the detail cases fail for the
  // wrong reason.
  rpcMock.mockImplementation(async (name: string) =>
    name === "get_market_product_summaries"
      ? { data: [summaryRow(1), summaryRow(2)], error: null }
      : { data: [], error: null }
  );
  fromMock.mockImplementation(() => query({ data: [], error: null }));
});

/** from() for one table; every other table answers with no rows. */
const onlyTable = (name: string, result: Result) => (table: string) =>
  query(table === name ? result : { data: [], error: null });
/** rpc() that fails for one function; the others stay healthy. */
const failingRpc = (failing: string) => async (name: string) =>
  name === failing
    ? { data: null, error: { code: "57014", message: "timeout" } }
    : { data: name === "get_market_product_summaries" ? [summaryRow(1), summaryRow(2)] : [], error: null };

const RETRY = "market-read-retry";
const RETRY_AFTER_PAUSE = "market-read-retry-after-pause";
const PAGE = "market-page";
const HISTORY_ROW = { product_id: 1, usd_price: 10, recorded_at: "2026-09-24T09:00:00" };
const HISTORY = [{ usd_price: 10, recorded_at: "2026-09-24T09:00:00" }];
const SALES_ROW = {
  bucket_date: "2026-09-24",
  granularity: "day",
  quantity_sold: 3,
  transaction_count: 2,
  low_sale_price: 9,
  high_sale_price: 11,
  market_price: 10,
};
const TIMEOUT = { data: null, error: { message: "timeout", code: "57014" } };

describe("how long entries live", () => {
  /** The market caches serverMarketData.ts declares when it starts with this secret. */
  function cachesWith(secret: string | undefined) {
    const before = process.env.REVALIDATE_SECRET;
    const known = nextCache.__registry.length;
    if (secret === undefined) delete process.env.REVALIDATE_SECRET;
    else process.env.REVALIDATE_SECRET = secret;
    try {
      jest.isolateModules(() => jest.requireActual("../serverMarketData"));
    } finally {
      if (before === undefined) delete process.env.REVALIDATE_SECRET;
      else process.env.REVALIDATE_SECRET = before;
    }
    const added = nextCache.__registry.slice(known);
    return added.filter(({ keyParts }) => ![RETRY, RETRY_AFTER_PAUSE, PAGE].includes(keyParts[0]));
  }

  it("is a day when the scraper hook is configured", () => {
    const caches = cachesWith("s".repeat(32));
    expect(caches.map(({ options }) => options.revalidate)).toEqual(Array(8).fill(86400));
  });

  it.each([undefined, "too-short"])("is an hour when the secret is %s", (secret) => {
    expect(cachesWith(secret).map(({ options }) => options.revalidate)).toEqual(Array(8).fill(3600));
  });

  it("ends early for every cache when the scraper reports a run", () => {
    const caches = cachesWith(undefined);
    for (const { options } of caches) {
      expect(options.tags).toHaveLength(1);
      // The hook marks these stale, and drops the copies for route handlers.
      expect([...SCRAPE_REVALIDATED_TAGS, "current-data"]).toEqual(expect.arrayContaining(options.tags!));
    }
    const keys = caches.flatMap(({ keyParts }) => keyParts);
    // Entries under the earlier names have another shape and must not be read.
    expect(keys).toEqual(expect.arrayContaining(["product-detail-rows-2", "market-history-metrics-3"]));
  });
});

describe("the tag that lets the scraper hook drop a page", () => {
  it.each([
    ["the exchange rate", getCachedExchangeRate],
    ["the catalog", getCachedMarketProductSummaries],
    ["volume metrics", getCachedVolumeMetrics],
    ["history metrics", () => getCachedHistoryMetrics([])],
    ["set analytics", getCachedSetAnalytics],
    ["a product", () => getCachedProductDetail(1)],
    ["an unknown product", () => getCachedProductDetail(999)],
  ])("is on every page that reads %s", async (_name, read) => {
    await read();
    expect(nextCache.__reads).toContain(PAGE);
    expect(nextCache.__nested).toEqual([]);
  });

  it("is on no market data, which must outlive the page for when the database fails", () => {
    const tagged = nextCache.__registry.filter(({ options }) => options.tags?.includes("market-pages"));
    expect(new Set(tagged.map(({ keyParts }) => keyParts.join()))).toEqual(new Set([PAGE]));
  });
});

it("gives route handlers a catalog of their own, with the one of the pages behind it", async () => {
  await getCachedMarketProductSummaries();
  const names = async () => (await getCurrentMarketProductSummaries()).map(({ id }) => id);
  rpcMock.mockImplementation(async () => ({ data: [summaryRow(3)], error: null }));
  expect(await names()).toEqual([3]);
  // The scraper hook drops it, and now the database does not answer.
  nextCache.__store.delete([...nextCache.__store.keys()].find((key) => key.startsWith("current-"))!);
  rpcMock.mockImplementation(failingRpc("get_market_product_summaries"));
  fromMock.mockImplementation(() => query(TIMEOUT));
  expect(await names()).toEqual([1, 2]);
  expect(nextCache.__nested).toEqual([]);
});

describe("product detail", () => {
  it("reads the summaries from their cache, never nested", async () => {
    expect((await getCachedProductDetail(1))?.siblings).toHaveLength(1);
    expect((await getCachedProductDetail(2))?.siblings).toHaveLength(1);
    expect(nextCache.__nested).toEqual([]);
    expect(rpcMock.mock.calls.filter(([name]) => name === "get_market_product_summaries")).toHaveLength(1);
  });

  it("lists the other products of the set by type, not by their last scrape", async () => {
    const box = { product_type_name: "booster_box", product_type_label: "Booster Box" };
    rpcMock.mockImplementation(async (name: string) => ({
      data: name === "get_market_product_summaries" ? [summaryRow(5), summaryRow(1), summaryRow(4), { ...summaryRow(9), ...box }] : [],
      error: null,
    }));
    expect((await getCachedProductDetail(1))?.siblings.map(({ id }) => id)).toEqual([9, 4, 5]);
  });

  describe("when the history already has a price that the catalog does not", () => {
    // 10 yesterday and 5 today, after a year around 7: every figure shows where it ends.
    const day = (daysAgo: number, time = "09:00:00") =>
      `${new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)}T${time}`;
    const rows = Array.from({ length: 381 }, (_, i) => ({
      product_id: 1,
      usd_price: i === 380 ? 5 : i === 379 ? 10 : 6 + (i % 3),
      recorded_at: day(380 - i, "00:06:31.52"),
    }));
    const upToYesterday = rows.slice(0, -1).map(({ usd_price, recorded_at }) => ({ usd_price, recorded_at }));
    const catalog = (fields: object) =>
      rpcMock.mockImplementation(async (name: string) => ({
        data: name === "get_market_product_summaries" ? [{ ...summaryRow(1), return_7d: 25, ...fields }] : [],
        error: null,
      }));
    const readHistory = () => {
      fromMock.mockImplementation((table: string) =>
        query({
          data:
            table === "product_price_history" ? rows
            : table === "products" ? [{ id: 1, year: rows, first: rows }]
            : [],
          error: null,
        })
      );
    };

    it("ends the product page's history at the price that it shows", async () => {
      catalog({ price_recorded_at: day(1, "00:04:10") });
      readHistory();
      const detail = await getCachedProductDetail(1);
      expect(detail?.product).toMatchObject({ usd_price: 10, price_recorded_at: day(1, "00:04:10") });
      expect(detail?.product.returns?.["7D"]).toBe(25);
      expect(detail?.history).toEqual(upToYesterday);
    });

    it("ends the figures of Market View there too", async () => {
      catalog({ price_recorded_at: day(1, "00:04:10") });
      readHistory();
      const figures = async () => (await getCachedHistoryMetrics(await getCachedMarketProductSummaries()))[1];
      const before = await figures();
      expect(before).toEqual({ ...getHistoryMetrics(upToYesterday, rows[0]), last7Days: expect.any(Array) });
      expect(before.last7Days.at(-1)).toBe(10);
      expect(before.cagr).toBeGreaterThan(0);

      // The hook has come: the same copy of the figures, and the new price.
      catalog({ usd_price: 5, price_recorded_at: day(0, "00:06:31.52") });
      nextCache.__stale.add("market-product-summaries");
      const after = await figures();
      expect(after).toEqual({ ...getHistoryMetrics(rows, rows[0]), last7Days: expect.any(Array) });
      expect(after.last7Days.at(-1)).toBe(5);
      expect(after.cagr).toBeLessThan(0);
    });

    it.each([
      ["a withheld price", { usd_price: null, price_recorded_at: day(1), return_7d: null }],
      ["a price without a date", { price_recorded_at: undefined }],
    ])("leaves the history whole for %s, and dates it by its newest row", async (_name, fields) => {
      catalog(fields);
      readHistory();
      const detail = await getCachedProductDetail(1);
      expect(detail?.history).toHaveLength(381);
      expect(detail?.product.price_recorded_at).toBe(rows[380].recorded_at);
      expect((await getCachedHistoryMetrics([detail!.product]))[1].last7Days.at(-1)).toBe(5);
    });
  });

  it("makes no per-product queries for an unknown id", async () => {
    expect(await getCachedProductDetail(999)).toBeNull();
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("does not cache a failed history query, and has the page retry soon", async () => {
    fromMock.mockImplementation(onlyTable("product_price_history", TIMEOUT));
    // Null, not []: the page must not call it a product without prices.
    expect(await getCachedProductDetail(1)).toMatchObject({ history: null, firstPrice: null });
    expect(nextCache.__reads).toContain(RETRY);

    nextCache.__reads.length = 0;
    fromMock.mockImplementation(onlyTable("product_price_history", { data: [HISTORY_ROW], error: null }));
    expect(await getCachedProductDetail(1)).toMatchObject({ history: HISTORY, firstPrice: HISTORY[0] });
    expect(nextCache.__reads).not.toContain(RETRY);
  });

  it("does not cache a failed sales query, and keeps the price history (N04)", async () => {
    fromMock.mockImplementation((table: string) =>
      query(
        table === "product_sales_history"
          ? TIMEOUT
          : { data: table === "product_price_history" ? [HISTORY_ROW] : [], error: null }
      )
    );
    const failed = await getCachedProductDetail(1);
    expect(failed?.salesHistory).toBeNull();
    expect(failed?.history).toEqual(HISTORY);

    fromMock.mockImplementation(onlyTable("product_sales_history", { data: [SALES_ROW], error: null }));
    expect((await getCachedProductDetail(1))?.salesHistory).toHaveLength(1);
  });

  it("does not cache a failed listings query", async () => {
    fromMock.mockImplementation(onlyTable("product_listings_history", TIMEOUT));
    expect((await getCachedProductDetail(1))?.listings).toBeNull();

    const listing = { active_listings: 4, total_quantity_available: 9, lowest_listing_price: 8, snapshot_date: "2026-09-24" };
    fromMock.mockImplementation(onlyTable("product_listings_history", { data: [listing], error: null }));
    expect((await getCachedProductDetail(1))?.listings).toEqual(listing);
  });

  it.each(["42P01", "PGRST205"])("degrades when the sales table does not exist yet (%s)", async (code) => {
    fromMock.mockImplementation((table: string) =>
      query(
        table === "product_sales_history"
          ? { data: null, error: { message: "does not exist", code } }
          : { data: table === "product_price_history" ? [HISTORY_ROW] : [], error: null }
      )
    );
    const detail = await getCachedProductDetail(1);
    expect(detail?.salesHistory).toEqual([]);
    expect(detail?.history).toHaveLength(1);
    expect(nextCache.__reads).not.toContain(RETRY);
  });
});

describe("failed reads", () => {
  const RATE = { usd_to_cad: 1.41, recorded_at: "2026-09-25T00:00:00" };

  it("does not cache a failed exchange-rate read", async () => {
    fromMock.mockImplementation(() => query({ data: null, error: { code: "PGRST116" } }));
    expect(await getCachedExchangeRate()).toBeNull();
    expect(nextCache.__reads).toContain(RETRY);
    fromMock.mockImplementation(() => query({ data: RATE, error: null }));
    expect(await getCachedExchangeRate()).toEqual({ rate: 1.41, date: "2026-09-25" });
  });

  it.each([null, 0, -1, "1.4", Number.NaN])("rejects a rate of %p", async (usd_to_cad) => {
    fromMock.mockImplementation(() => query({ data: { ...RATE, usd_to_cad }, error: null }));
    expect(await getCachedExchangeRate()).toBeNull();
  });

  it("keeps the last good rate when a refresh fails, and has the page retry soon", async () => {
    fromMock.mockImplementation(() => query({ data: RATE, error: null }));
    await getCachedExchangeRate();
    expect(nextCache.__reads).not.toContain(RETRY);

    nextCache.__stale.add("exchange-rate");
    fromMock.mockImplementation(() => query(TIMEOUT));
    expect(await getCachedExchangeRate()).toEqual({ rate: 1.41, date: "2026-09-25" });
    expect(nextCache.__reads).toContain(RETRY);
  });

  it("has the page retry much sooner when the database was not asked at all", async () => {
    fromMock.mockImplementation(() => query({ data: RATE, error: null }));
    await getCachedExchangeRate();
    nextCache.__stale.add("exchange-rate");
    // As the library reports it.
    fromMock.mockImplementation(() => query({ data: null, error: { code: "", message: `Error: ${NOT_ASKED}` } }));
    expect(await getCachedExchangeRate()).toEqual({ rate: 1.41, date: "2026-09-25" });
    expect(nextCache.__reads).toContain(RETRY_AFTER_PAUSE);
    expect(nextCache.__reads).not.toContain(RETRY);
    const options = [RETRY_AFTER_PAUSE, RETRY].map(
      (key) => nextCache.__registry.find(({ keyParts }) => keyParts[0] === key)?.options
    );
    // The tag tells api/refresh which pages to make again when the database is back.
    expect(options).toEqual([60, 300].map((revalidate) => ({ revalidate, tags: ["incomplete-pages"] })));
  });

  it("does not cache a failed volume read", async () => {
    rpcMock.mockImplementation(failingRpc("get_market_product_volume_metrics"));
    expect(await getCachedVolumeMetrics()).toEqual({});
    rpcMock.mockImplementation(async () => ({ data: [{ product_id: 7, units_sold_30d: 3 }], error: null }));
    expect(await getCachedVolumeMetrics()).toEqual({ 7: { product_id: 7, units_sold_30d: 3 } });
  });

  it("does not cache a failed history-metrics read, and has the page retry soon", async () => {
    const products = await getCachedMarketProductSummaries();
    fromMock.mockImplementation(onlyTable("products", TIMEOUT));
    expect(await getCachedHistoryMetrics(products)).toEqual({});
    expect(nextCache.__reads).toContain(RETRY);
    fromMock.mockImplementation(
      onlyTable("products", { data: [{ id: 2, year: HISTORY, first: HISTORY }], error: null })
    );
    expect(await getCachedHistoryMetrics(products)).toEqual({
      2: { cagr: null, maxDrawdown: null, volatility30d: null, last7Days: expect.any(Array) },
    });
  });

  it("computes the set figures from the tables when their function fails, and keeps them", async () => {
    rpcMock.mockImplementation(failingRpc("get_set_analytics"));
    const read = async () => (await getCachedSetAnalytics()).map((row) => [row.key, row.productCount]);
    expect(await read()).toEqual([["S:Set", 2]]);
    expect(nextCache.__nested).toEqual([]);
    rpcMock.mockClear();
    expect(await read()).toEqual([["S:Set", 2]]);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("does not show the last good set figures for good while their function fails", async () => {
    const catalogWithReturn = (return_90d: number) => async (name: string) =>
      name === "get_market_product_summaries"
        ? { data: [{ ...summaryRow(1), return_90d }], error: null }
        : TIMEOUT;
    rpcMock.mockImplementation(async () => ({ data: [{ key: "S:Set", avg90: 14.16, rank: 8 }], error: null }));
    expect(await getCachedSetAnalytics()).toMatchObject([{ avg90: 14.16, rank: 8 }]);
    // Every scrape marks the entry stale. The previous one is still there.
    nextCache.__stale.add("set-analytics");
    for (const change of [-4.46, -14.02]) {
      rpcMock.mockImplementation(catalogWithReturn(change));
      expect(await getCachedSetAnalytics()).toMatchObject([{ key: "S:Set", avg90: change, rank: 1 }]);
    }
    expect(nextCache.__nested).toEqual([]);
  });
});

describe("a database function that is always too slow", () => {
  afterEach(() => mockIsPaused.mockReturnValue(false));

  it("gives way to the tables one try later, not in front of a waiting visitor", async () => {
    await getCachedMarketProductSummaries();
    nextCache.__stale.add("market-product-summaries");
    rpcMock.mockClear();
    mockIsPaused.mockReturnValue(true);
    rpcMock.mockImplementation(failingRpc("get_market_product_summaries"));
    expect(await getCachedMarketProductSummaries()).toHaveLength(2);
    // Another page during the pause does not use up the turn of the tables.
    expect(await getCachedMarketProductSummaries()).toHaveLength(2);
    expect(fromMock).not.toHaveBeenCalled();

    mockIsPaused.mockReturnValue(false);
    rpcMock.mockClear();
    await getCachedMarketProductSummaries();
    expect(rpcMock).not.toHaveBeenCalled();
    expect(fromMock).toHaveBeenCalledWith("products");

    // And the function again after that.
    rpcMock.mockImplementation(async () => ({ data: [summaryRow(3)], error: null }));
    expect((await getCachedMarketProductSummaries()).map(({ id }) => id)).toEqual([3]);
  });

  it("does the same for the set figures", async () => {
    mockIsPaused.mockReturnValue(true);
    rpcMock.mockImplementation(failingRpc("get_set_analytics"));
    await expect(getCachedSetAnalytics()).rejects.toThrow("timeout");
    mockIsPaused.mockReturnValue(false);
    rpcMock.mockClear();
    expect(await getCachedSetAnalytics()).toHaveLength(1);
    expect(rpcMock).not.toHaveBeenCalledWith("get_set_analytics");
  });
});

it("runs one query for pages that regenerate at the same moment", async () => {
  // The cache is empty for all of them, as it is stale for all after a scrape.
  const products = await Promise.all(Array.from({ length: 50 }, () => getCachedMarketProductSummaries()));
  expect(products.every((list) => list.length === 2)).toBe(true);
  expect(rpcMock).toHaveBeenCalledTimes(1);

  nextCache.__stale.add("market-product-summaries");
  await getCachedMarketProductSummaries();
  expect(rpcMock).toHaveBeenCalledTimes(2);
});
