/**
 * Tests for the freshness derivation on serverMarketData's fallback paths.
 *
 * These paths run when the summaries RPC is unavailable, and they used to read
 * freshness out of a year-long price history fetched through a page cap. That
 * fetch is ordered oldest-first and production overruns the cap by a factor of
 * two, so the newest row it could ever see was ~6 months old and every product
 * in the catalog was judged stale. The freshness signal now comes from its own
 * tolerance-window query; what follows pins that down.
 */

jest.mock("server-only", () => ({}));

const rpcMock = jest.fn();
const fromMock = jest.fn();
const lastPricedLookup = jest.fn();

jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: rpcMock,
    from: fromMock,
  }),
}));

jest.mock("../logger", () => ({
  logSupabaseError: jest.fn(),
  logCaughtError: jest.fn(),
}));

jest.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

import { logSupabaseError } from "../logger";
import {
  fetchNewestPricedAtForProducts,
  getCachedMarketProductSummaries,
} from "../serverMarketData";

type HistoryRow = {
  product_id: number;
  usd_price: number;
  recorded_at: string;
};

const PRODUCT_ROW = {
  id: 42,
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

/**
 * Stand in for the two price-history queries the fallback issues.
 *
 * `longWindow` is the 367-day fetch the returns are built from; `recentWindow`
 * is the freshness query. They are distinguished by their `gte` bound, exactly
 * as the real ones are. `lastPriced` answers the lookup for products the
 * freshness query did not find; `lastPricedLookup` records what it asked for.
 */
function mockSupabase(
  longWindow: HistoryRow[],
  recentWindow: HistoryRow[],
  // The newest row of a product outside the window; an Error fails the lookup.
  lastPriced: string | null | Error = null
) {
  const toleranceBound = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000)
    .toISOString()
    .split("T")[0];

  fromMock.mockImplementation((table: string) => {
    if (table === "products") {
      return {
        select: () => ({
          eq: () => ({
            order: () => Promise.resolve({ data: [PRODUCT_ROW], error: null }),
          }),
          in: (_column: string, ids: number[]) => ({
            order: (column: string, options: unknown) => ({
              limit: (count: number) => {
                lastPricedLookup(ids, column, options, count);
                return Promise.resolve(
                  lastPriced instanceof Error
                    ? { data: null, error: { code: "57014", message: lastPriced.message } }
                    : {
                        data: ids.map((id) => ({
                          id,
                          product_price_history:
                            lastPriced === null ? [] : [{ recorded_at: lastPriced }],
                        })),
                        error: null,
                      }
                );
              },
            }),
          }),
        }),
      };
    }

    if (table === "product_price_history") {
      return {
        select: () => ({
          in: () => ({
            gte: (_column: string, bound: string) => ({
              // Two order() calls: recorded_at, then id as the page-stable
              // tiebreaker.
              order: () => ({
                order: () => ({
                  range: (from: number) => {
                    const rows =
                      bound >= toleranceBound ? recentWindow : longWindow;
                    return Promise.resolve({
                      data: from === 0 ? rows : [],
                      error: null,
                    });
                  },
                }),
              }),
            }),
          }),
        }),
      };
    }

    throw new Error(`unexpected table in this test: ${table}`);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  // Force the fallback path: the summaries RPC is unavailable.
  rpcMock.mockResolvedValue({ data: null, error: { message: "boom" } });
});

describe("market products fallback freshness", () => {
  it("keeps the price when a recent row exists, even though the long history is stale", async () => {
    // The regression in one case: the paged year of history stops months back
    // because the cap truncated it, while the product is in fact priced daily.
    mockSupabase(
      [
        {
          product_id: 42,
          usd_price: 449.95,
          recorded_at: recordedDaysAgo(183),
        },
      ],
      [{ product_id: 42, usd_price: 449.95, recorded_at: recordedDaysAgo(1) }]
    );

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBe(449.95);
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(1));
    // Dated already, so nothing more is asked.
    expect(lastPricedLookup).not.toHaveBeenCalled();
  });

  it("withholds a price the newest history row disagrees with", async () => {
    // products.usd_price and the history row are two independent writes in
    // main.py; a failed update leaves the cached value behind its own
    // timestamp. A fresh timestamp must not launder a stale value.
    mockSupabase(
      [{ product_id: 42, usd_price: 449.95, recorded_at: recordedDaysAgo(183) }],
      // recorded today, but the row's price is NOT what products.usd_price holds
      [{ product_id: 42, usd_price: 501.5, recorded_at: recordedDaysAgo(1) }]
    );

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBeNull();
  });

  it("withholds the price when the product has no row in the tolerance window", async () => {
    mockSupabase(
      [
        {
          product_id: 42,
          usd_price: 449.95,
          recorded_at: recordedDaysAgo(95),
        },
      ],
      [],
      recordedDaysAgo(95)
    );

    const products = await getCachedMarketProductSummaries();

    expect(products).toHaveLength(1);
    expect(products[0].usd_price).toBeNull();
    // The last-known date still survives the guard, for the product page.
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(95));
  });

  it("dates a stale product by its newest row, not by where the page cap cut the history", async () => {
    mockSupabase(
      // The newest row the capped fetch still contains is half a year old.
      [{ product_id: 42, usd_price: 449.95, recorded_at: recordedDaysAgo(183) }],
      [],
      recordedDaysAgo(40)
    );

    const products = await getCachedMarketProductSummaries();

    expect(products[0].usd_price).toBeNull();
    expect(products[0].price_recorded_at).toBe(recordedDaysAgo(40));
    expect(lastPricedLookup).toHaveBeenCalledWith(
      [42],
      "recorded_at",
      { referencedTable: "product_price_history", ascending: false },
      1
    );
  });

  it("tells a product that was never priced from one whose date is unknown", async () => {
    mockSupabase([], [], null);
    expect((await getCachedMarketProductSummaries())[0].price_recorded_at).toBeNull();

    mockSupabase(
      [{ product_id: 42, usd_price: 449.95, recorded_at: recordedDaysAgo(183) }],
      [],
      new Error("timeout")
    );
    const [unknown] = await getCachedMarketProductSummaries();
    expect(unknown.usd_price).toBeNull();
    expect(unknown.price_recorded_at).toBeUndefined();
    expect(logSupabaseError).toHaveBeenCalledWith("server_last_priced_at_failed", expect.anything());
  });
});

describe("fetchNewestPricedAtForProducts", () => {
  beforeEach(() => jest.clearAllMocks());

  it("asks nothing for no products", async () => {
    expect(await fetchNewestPricedAtForProducts([])).toEqual(new Map());
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("fails closed: a failed lookup dates nothing", async () => {
    const range = async () => ({ data: null, error: { code: "57014", message: "timeout" } });
    fromMock.mockImplementation(() => ({
      select: () => ({ in: () => ({ gte: () => ({ order: () => ({ order: () => ({ range }) }) }) }) }),
    }));
    expect(await fetchNewestPricedAtForProducts([42])).toEqual(new Map());
    expect(logSupabaseError).toHaveBeenCalledWith("server_price_freshness_failed", expect.anything());
  });
});
