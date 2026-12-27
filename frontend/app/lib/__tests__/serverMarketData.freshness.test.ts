/**
 * Tests for serverMarketData's fallback, which runs when the summaries RPC is
 * unavailable.
 *
 * It used to read a year of everybody's price history through a page cap.
 * Production overruns that cap by a factor of two, so the rows it kept were
 * the oldest ones: at first every product was judged stale, and after that was
 * fixed most returns still came back blank. What follows pins both down.
 */

jest.mock("server-only", () => ({}));

const rpcMock = jest.fn();
const fromMock = jest.fn();

jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: rpcMock,
    from: fromMock,
  }),
}));

jest.mock("../logger", () => ({
  logSupabaseError: jest.fn(),
  logCaughtError: jest.fn(),
  logWarning: jest.fn(),
}));

jest.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

import type { Product } from "../../components/ProductPrices/types";
import { logCaughtError, logSupabaseError } from "../logger";
import {
  fetchNewestPricedAtForProducts,
  getCachedHistoryMetrics,
  getCachedMarketProductSummaries,
  getCachedSetAnalytics,
} from "../serverMarketData";
import { getHistoryMetrics } from "../marketMath";
import { createFakePostgrest, type FakeQuery } from "../testing/fakePostgrest";

type HistoryRow = {
  product_id: number;
  usd_price: number;
  recorded_at: string;
};

const PRODUCT_ROW = {
  id: 42,
  active: true,
  usd_price: 449.95,
  last_updated: "2026-08-11T04:00:00",
  url: "https://example.com/42",
  image_url: null,
  variant: null,
  sku: null,
  sets: [
    {
      id: 7,
      name: "XY",
      code: "XY",
      release_date: "2014-02-05",
      generation_id: 6,
      expansion_type: null,
      generations: [{ id: 6, name: "XY" }],
    },
  ],
  product_types: [{ id: 3, name: "elite_trainer_box", label: "ETB" }],
};

function recordedDaysAgo(days: number): string {
  const now = new Date();
  return `${new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days)
  )
    .toISOString()
    .split("T")[0]}T09:00:00`;
}

const priced = (days: number, usd_price = 449.95, product_id = 42): HistoryRow => ({
  product_id,
  usd_price,
  recorded_at: recordedDaysAgo(days),
});

let queries: FakeQuery[];
function mockDatabase(history: HistoryRow[], products: object[] = [PRODUCT_ROW]) {
  queries = [];
  fromMock.mockImplementation(
    createFakePostgrest(
      { products: products as Record<string, unknown>[], product_price_history: history },
      queries
    )
  );
}

/** Every query answers with this error. */
function mockFailingDatabase() {
  const query: Record<string, unknown> = {
    then: (resolve: (result: unknown) => unknown) =>
      resolve({ data: null, error: { code: "57014", message: "timeout" } }),
  };
  for (const method of ["select", "eq", "in", "not", "gte", "lt", "order", "limit", "range"]) {
    query[method] = () => query;
  }
  fromMock.mockImplementation(() => query);
}

beforeEach(() => {
  jest.clearAllMocks();
  // Force the fallback path: the summaries RPC is unavailable.
  rpcMock.mockResolvedValue({ data: null, error: { message: "boom" } });
});

describe("market products fallback freshness", () => {
  it("keeps the price when a recent row exists", async () => {
    mockDatabase([priced(183), priced(1)]);

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBe(449.95);
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(1));
  });

  it("withholds a price the newest history row disagrees with", async () => {
    // products.usd_price and the history row are two independent writes in
    // main.py; a failed update leaves the cached value behind its own
    // timestamp. A fresh timestamp must not launder a stale value.
    mockDatabase([priced(183), priced(1, 501.5)]);

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBeNull();
    expect(products[0].returns).toBeNull();
  });

  it("withholds the price when the product has no row in the tolerance window", async () => {
    mockDatabase([priced(95)]);

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBeNull();
    // The last-known date still survives the guard, for the product page.
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(95));
  });

  it("dates a stale product by its newest row, however old", async () => {
    mockDatabase([priced(900), priced(500), priced(400)]);

    const products = await getCachedMarketProductSummaries();

    expect(products[0].usd_price).toBeNull();
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(400));
  });

  it("tells a product that was never priced from a failed lookup", async () => {
    mockDatabase([]);
    expect((await getCachedMarketProductSummaries())[0].price_recorded_at).toBeNull();

    // A failure publishes nothing, so no product is ever called "never priced".
    mockFailingDatabase();
    await expect(getCachedMarketProductSummaries()).rejects.toThrow("timeout");
    expect(logSupabaseError).toHaveBeenCalledWith(
      "server_market_products_failed",
      expect.objectContaining({ code: "57014" })
    );
  });
});

describe("market products fallback returns", () => {
  it("measures each return from the newest price on or before its day", async () => {
    mockDatabase(
      [
        priced(0, 110),
        priced(1, 100),
        priced(8, 88),
        priced(7, 80),
        priced(6, 70),
        priced(33, 55),
        priced(90, 44),
        priced(180, 22),
        priced(365, 11),
      ],
      [{ ...PRODUCT_ROW, usd_price: 110 }]
    );
    const [{ returns }] = await getCachedMarketProductSummaries();
    expect(returns?.["1D"]).toBeCloseTo(10, 6);
    expect(returns?.["7D"]).toBeCloseTo(37.5, 6);
    expect(returns?.["1M"]).toBeCloseTo(100, 6);
    expect(returns?.["3M"]).toBeCloseTo(150, 6);
    expect(returns?.["6M"]).toBeCloseTo(400, 6);
    expect(returns?.["1Y"]).toBeCloseTo(900, 6);
  });

  it("gives no return when the only older price is too far from its day", async () => {
    // Same limits as get_market_product_returns: 7 days for 7D and 1M, 14 for the rest.
    mockDatabase([priced(1), priced(15), priced(38), priced(105), priced(195), priced(380)]);
    const [{ returns }] = await getCachedMarketProductSummaries();
    expect(returns).toMatchObject({ "7D": null, "1M": null, "3M": null, "6M": null, "1Y": null });
  });

  it("never measures a price against itself", async () => {
    // Current for 14 days, so a 10-day-old price is shown. It is also the newest
    // price from before the 7D window, where it used to give 0%.
    mockDatabase([priced(10), priced(33, 400)]);
    const [{ usd_price, returns }] = await getCachedMarketProductSummaries();
    expect(usd_price).toBe(449.95);
    expect(returns).toMatchObject({ "1D": null, "7D": null });
    expect(returns?.["1M"]).toBeCloseTo(12.4875, 6);
    // On the seventh day there is still nothing after it, on the sixth there is.
    mockDatabase([priced(7), priced(9, 400)]);
    expect((await getCachedMarketProductSummaries())[0].returns?.["7D"]).toBeNull();
    mockDatabase([priced(6), priced(9, 400)]);
    expect((await getCachedMarketProductSummaries())[0].returns?.["7D"]).toBeCloseTo(12.4875, 6);
  });

  it("gives no 1D return before today's price, or across a missed day", async () => {
    mockDatabase([priced(1), priced(2, 400)]);
    expect((await getCachedMarketProductSummaries())[0].returns?.["1D"]).toBeNull();
    mockDatabase([priced(0), priced(2, 400)]);
    expect((await getCachedMarketProductSummaries())[0].returns?.["1D"]).toBeNull();
  });

  it("cuts nothing off at production size, in one request and seven rows a product", async () => {
    const DAYS = 381;
    const products = Array.from({ length: 330 }, (_, i) => ({
      ...PRODUCT_ROW,
      id: i + 1,
      usd_price: 200,
    }));
    mockDatabase(
      products.flatMap(({ id }) =>
        // 200 today, 199.5 yesterday, and so on back to 10.
        Array.from({ length: DAYS }, (_, d) => priced(d, 200 - d / 2, id))
      ),
      products
    );

    const result = await getCachedMarketProductSummaries();

    expect(result).toHaveLength(330);
    for (const { usd_price, returns } of result) {
      expect(usd_price).toBe(200);
      expect(returns?.["7D"]).toBeCloseTo((3.5 / 196.5) * 100, 6);
      expect(returns?.["6M"]).toBeCloseTo((90 / 110) * 100, 6);
      expect(returns?.["1Y"]).toBeCloseTo((182.5 / 17.5) * 100, 6);
    }
    expect(queries).toEqual([{ table: "products", rowsRead: 330 * 8 }]);
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("reads every product of a catalog larger than one response", async () => {
    const products = Array.from({ length: 1001 }, (_, i) => ({ ...PRODUCT_ROW, id: i + 1 }));
    mockDatabase([priced(1, 449.95, 1001)], products);
    const result = await getCachedMarketProductSummaries();
    expect(new Set(result.map((p) => p.id)).size).toBe(1001);
    expect(result.find((p) => p.id === 1001)?.usd_price).toBe(449.95);
  });
});

describe("set analytics fallback", () => {
  it("covers the whole year for every set at production size", async () => {
    // 66 sets of 5 products. Each fell from 300 to 100 until 30 days ago, then
    // recovered to 200: the drawdown needs the old rows, the trend the new ones.
    // The prices of more than a year ago are higher still, and do not count.
    const products = Array.from({ length: 330 }, (_, i) => ({
      ...PRODUCT_ROW,
      id: i + 1,
      usd_price: 200,
      sets: [{ ...PRODUCT_ROW.sets[0], id: i % 66, code: `S${i % 66}`, name: `Set ${i % 66}` }],
    }));
    const priceOn = (daysAgo: number) =>
      daysAgo >= 30 ? 100 + (200 * (daysAgo - 30)) / 335 : 200 - (100 * daysAgo) / 30;
    mockDatabase(
      products.flatMap(({ id }) =>
        Array.from({ length: 380 }, (_, d) => priced(d, priceOn(d), id))
      ),
      products
    );

    const rows = await getCachedSetAnalytics();

    expect(rows).toHaveLength(66);
    for (const row of rows) {
      expect(row.productCount).toBe(5);
      expect(row.avg30).toBeCloseTo(100, 6);
      expect(row.maxDrawdown365).toBeCloseTo((200 / 300) * 100, 6);
      expect(row.trend90).toBeGreaterThan(0);
      expect(row.volatility90).toBeGreaterThan(0);
    }
    // The catalog, then the series, 50 products at a time.
    expect(queries).toHaveLength(1 + 7);
    expect(logCaughtError).not.toHaveBeenCalled();
  });
});

it("leaves a product without any price of its own out of a set's figures", async () => {
  const fallingFrom = (top: number, id: number) => [priced(3, top, id), priced(2, 100, id), priced(1, 100, id)];
  mockDatabase(
    [...fallingFrom(200, 1), ...fallingFrom(1000, 2)],
    [{ ...PRODUCT_ROW, id: 1, usd_price: 100 }, { ...PRODUCT_ROW, id: 2, usd_price: null }]
  );
  const [row] = await getCachedSetAnalytics();
  expect(row.productCount).toBe(2);
  expect(row.maxDrawdown365).toBeCloseTo(50, 6);
});

it("leaves a missing return out of the scores instead of counting it as 0%", async () => {
  // Set A has a year of prices. Set B, 40 days old, has only its 1M return.
  const inSet = (id: number, code: string) => ({
    ...PRODUCT_ROW, id, usd_price: 110, sets: [{ ...PRODUCT_ROW.sets[0], id, code, name: `Set ${code}` }],
  });
  mockDatabase(
    [
      ...[0, 7, 30].map((d) => priced(d, d === 30 ? 100 : 110, 1)),
      ...[90, 365].map((d) => priced(d, 55, 1)),
      ...[0, 7, 30, 40].map((d) => priced(d, d >= 30 ? 100 : 110, 2)),
    ],
    [inSet(1, "A"), inSet(2, "B")]
  );
  const rows = await getCachedSetAnalytics();
  const a = rows.find((row) => row.code === "A")!;
  const b = rows.find((row) => row.code === "B")!;
  expect(a.momentumScore).toBeCloseTo(100 * 0.5 + 10 * 0.3 + 100 * 0.2, 6);
  expect(b).toMatchObject({ avg90: null, avg365: null });
  expect(b.momentumScore).toBeCloseTo(10, 6);
  expect(b.investScore).not.toBeNull();
});

describe("history metrics", () => {
  it("covers every active product and its whole year at production size", async () => {
    const products = [
      ...Array.from({ length: 330 }, (_, i) => ({ ...PRODUCT_ROW, id: i + 1 })),
      { ...PRODUCT_ROW, id: 331, active: false },
    ];
    // Down from 300 a year ago to 100, back up to 200. Products differ in how
    // unsteady the recovery is.
    const priceOn = (daysAgo: number, id: number) =>
      daysAgo >= 30 ? 100 + (200 * (daysAgo - 30)) / 336 : 200 - (100 * daysAgo) / 30 + (daysAgo % 2) * (id / 10);
    const historyOf = (id: number) =>
      Array.from({ length: 400 }, (_, i) => priced(399 - i, priceOn(399 - i, id), id));
    // Newest first in the table: the order has to come from the query.
    mockDatabase(products.flatMap(({ id }) => historyOf(id).reverse()), products);

    const metrics = await getCachedHistoryMetrics(products as unknown as Product[]);

    expect(Object.keys(metrics)).toHaveLength(330);
    for (const id of [1, 50, 51, 330]) {
      expect(metrics[id]).toEqual({
        ...getHistoryMetrics(historyOf(id), historyOf(id)[0]),
        last7Days: [7, 6, 5, 4, 3, 2, 1, 0].map((daysAgo) => priceOn(daysAgo, id)),
      });
    }
    expect(metrics[1].cagr).toBeLessThan(0);
    expect(metrics[330].volatility30d).toBeGreaterThan(metrics[1].volatility30d!);
    expect(queries).toHaveLength(7);
    expect(Math.max(...queries.map(({ rowsRead }) => rowsRead))).toBe(50 * (1 + 380 + 1));
  });

  it("stops after a last full page, and gives a product without prices no figures", async () => {
    const products = Array.from({ length: 50 }, (_, i) => ({ ...PRODUCT_ROW, id: i + 1 }));
    mockDatabase([priced(1, 449.95, 50)], products);
    const metrics = await getCachedHistoryMetrics(products as unknown as Product[]);
    expect(metrics).toEqual({
      50: { cagr: null, maxDrawdown: null, volatility30d: null, last7Days: [449.95] },
    });
    expect(queries).toHaveLength(2);
  });
});

describe("fetchNewestPricedAtForProducts", () => {
  it("asks nothing for no products", async () => {
    expect(await fetchNewestPricedAtForProducts([])).toEqual(new Map());
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("gives the newest price of each product, whatever its age", async () => {
    mockDatabase(
      [priced(3, 10, 1), priced(2, 11, 1), priced(700, 9, 2)],
      [1, 2, 3].map((id) => ({ ...PRODUCT_ROW, id, active: false }))
    );
    expect(await fetchNewestPricedAtForProducts([1, 2, 3])).toEqual(
      new Map([
        [1, { recordedAt: recordedDaysAgo(2), usdPrice: 11 }],
        [2, { recordedAt: recordedDaysAgo(700), usdPrice: 9 }],
      ])
    );
  });

  it("rejects when the lookup fails: that is not a product without a price", async () => {
    mockFailingDatabase();
    await expect(fetchNewestPricedAtForProducts([42])).rejects.toThrow("timeout");
    expect(logSupabaseError).toHaveBeenCalledWith("server_price_freshness_failed", expect.anything());
  });
});
