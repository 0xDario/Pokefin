/** @jest-environment node */
jest.mock("server-only", () => ({}));
jest.mock("../../serverMarketData", () => ({
  getCurrentMarketProductSummaries: jest.fn(),
  fetchNewestPricedAtForProducts: jest.fn(),
}));
jest.mock("../dailyRates", () => ({ loadDailyRates: jest.fn(async () => [["2025-07-04", 1.36]]) }));
jest.mock("../../logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));

import { logSupabaseError } from "../../logger";
import type { NewHoldingInput } from "../../../components/Portfolio/types";
import {
  fetchNewestPricedAtForProducts,
  getCurrentMarketProductSummaries,
} from "../../serverMarketData";
import {
  PRICE_WAIT_AFTER_WRITE_MS,
  getOrCreatePortfolio,
  insertHolding,
  insertImportedHoldings,
  loadPortfolioPayload,
  updateHolding,
  deleteHolding,
} from "../portfolioRepo";

type Result = { data?: unknown; error?: { code?: string; message?: string } | null };
type Call = { method: string; args: unknown[] };

/** Every method returns the builder; awaiting it resolves to `result`. */
function q(result: Result) {
  const calls: Call[] = [];
  const builder: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          const settled = Promise.resolve({ data: null, error: null, ...result });
          return settled.then.bind(settled);
        }
        if (prop === "calls") return calls;
        return (...args: unknown[]) => {
          calls.push({ method: String(prop), args });
          return builder;
        };
      },
    }
  );
  return builder as unknown as { calls: Call[] };
}

const fromMock = jest.fn();
const supabase = { from: fromMock } as never;
const summariesMock = getCurrentMarketProductSummaries as jest.Mock;
const newestMock = fetchNewestPricedAtForProducts as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  summariesMock.mockResolvedValue([]);
  newestMock.mockResolvedValue(new Map());
});

const PORTFOLIO = { id: 7, user_id: "user-1", name: "My Portfolio" };
const KEY = "0b7c8f2e-3a1d-4c5e-9f6a-7b8c9d0e1f2a";
const INPUT: NewHoldingInput = {
  product_id: 42,
  quantity: 2,
  purchase_price_usd: 100,
  purchase_date: "2026-01-15",
  notes: null,
  client_idempotency_key: KEY,
};
const row = (overrides: object = {}) => ({
  id: 5,
  portfolio_id: 7,
  product_id: 42,
  quantity: 2,
  products: { id: 42, usd_price: 449.95 },
  ...overrides,
});
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) + "T09:00:00";

/** Answer successive .from() calls with these results, and return the builders. */
function queue(...results: Result[]) {
  const builders = results.map(q);
  for (const builder of builders) fromMock.mockReturnValueOnce(builder);
  return builders;
}
const argsOf = (builder: { calls: Call[] }, method: string) =>
  builder.calls.filter((c) => c.method === method).map((c) => c.args);

describe("getOrCreatePortfolio", () => {
  it("returns the existing portfolio without inserting", async () => {
    queue({ data: PORTFOLIO });
    expect(await getOrCreatePortfolio(supabase, "user-1")).toEqual(PORTFOLIO);
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  it("creates one on first use", async () => {
    const [, insert] = queue({ data: null }, { data: PORTFOLIO });
    expect(await getOrCreatePortfolio(supabase, "user-1")).toEqual(PORTFOLIO);
    expect(argsOf(insert, "insert")).toEqual([[{ user_id: "user-1", name: "My Portfolio" }]]);
  });

  it("reads the winner when two first loads race", async () => {
    queue({ data: null }, { error: { code: "23505" } }, { data: PORTFOLIO });
    expect(await getOrCreatePortfolio(supabase, "user-1")).toEqual(PORTFOLIO);
  });

  it("returns null and logs on any other error", async () => {
    queue({ error: { code: "57014" } });
    expect(await getOrCreatePortfolio(supabase, "user-1")).toBeNull();
    expect(logSupabaseError).toHaveBeenCalledWith("portfolio_fetch_failed", { code: "57014" });
    queue({ data: null }, { error: { code: "42501" } });
    expect(await getOrCreatePortfolio(supabase, "user-1")).toBeNull();
  });
});

describe("loadPortfolioPayload", () => {
  async function loadPrice() {
    queue({ data: PORTFOLIO }, { data: [row()] });
    const payload = await loadPortfolioPayload(supabase, "user-1");
    return payload!.holdings[0].products;
  }

  // get_market_product_summaries covers active products only, so a holding of
  // a deactivated one is absent from the map. Absence is evidence of neither
  // staleness nor freshness, so it is looked up rather than assumed.
  it("keeps a deactivated product's price when it was recorded recently", async () => {
    newestMock.mockResolvedValue(new Map([[42, { recordedAt: yesterday(), usdPrice: 449.95 }]]));
    expect((await loadPrice()).usd_price).toBe(449.95);
    expect(newestMock).toHaveBeenCalledWith([42]);
  });

  it("withholds a deactivated product's price when nothing was recorded recently", async () => {
    expect((await loadPrice()).usd_price).toBeNull();
  });

  it("takes the guarded price when the product is present", async () => {
    summariesMock.mockResolvedValue([{ id: 42, usd_price: null, price_recorded_at: "2026-05-08T04:07:55" }]);
    const product = await loadPrice();
    expect(product.usd_price).toBeNull();
    expect(product.price_recorded_at).toBe("2026-05-08T04:07:55");
    expect(newestMock).not.toHaveBeenCalled();
  });

  it("withholds every price when the freshness source itself fails, and says that it did", async () => {
    summariesMock.mockRejectedValue(new Error("summaries unavailable"));
    expect(await loadPrice()).toMatchObject({ usd_price: null, price_unavailable: true });
    // Not the same as a product without a current price.
    summariesMock.mockResolvedValue([{ id: 42, usd_price: null }]);
    expect(await loadPrice()).toMatchObject({ usd_price: null, price_unavailable: false });
  });

  it("says so too when only the lookup of a deactivated product fails", async () => {
    newestMock.mockRejectedValue(new Error("timeout"));
    expect(await loadPrice()).toMatchObject({ usd_price: null, price_unavailable: true });
  });

  it("applies the 14 days again to a price from the cache", async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    summariesMock.mockResolvedValue([{ id: 42, usd_price: 500, price_recorded_at: daysAgo(13) }]);
    expect((await loadPrice()).usd_price).toBe(500);
    summariesMock.mockResolvedValue([{ id: 42, usd_price: 500, price_recorded_at: daysAgo(20) }]);
    expect(await loadPrice()).toMatchObject({ usd_price: null, price_recorded_at: daysAgo(20), price_unavailable: false });
  });

  it("reports a failed holdings read as a failure, not as an empty portfolio", async () => {
    queue({ data: PORTFOLIO }, { error: { code: "57014" } });
    expect(await loadPortfolioPayload(supabase, "user-1")).toBeNull();
  });

  it("reads every page of a portfolio above the row limit of one answer", async () => {
    const page = (count: number) => ({ data: Array.from({ length: count }, (_, id) => row({ id })) });
    const [, first, second] = queue({ data: PORTFOLIO }, page(1000), page(100));
    const payload = await loadPortfolioPayload(supabase, "user-1");
    expect(payload!.holdings).toHaveLength(1100);
    expect(payload!.daily_rates).toEqual([["2025-07-04", 1.36]]);
    expect([argsOf(first, "range"), argsOf(second, "range")]).toEqual([[[0, 999]], [[1000, 1999]]]);
  });

  it("reads only the caller's portfolio", async () => {
    const [, holdings] = queue({ data: PORTFOLIO }, { data: [] });
    await loadPortfolioPayload(supabase, "user-1");
    expect(argsOf(holdings, "eq")).toEqual([["portfolio_id", 7]]);
  });
});

describe("insertHolding", () => {
  it("inserts with the server's portfolio id and the caller's key", async () => {
    summariesMock.mockResolvedValue([{ id: 42, usd_price: 500, price_recorded_at: yesterday() }]);
    const [insert] = queue({ data: row() });
    const result = await insertHolding(supabase, 7, INPUT);
    expect(result).toMatchObject({ status: "inserted", holding: { id: 5, products: { usd_price: 500 } } });
    expect(argsOf(insert, "insert")).toEqual([[{ portfolio_id: 7, ...INPUT }]]);
  });

  it("returns the existing row when the key already landed", async () => {
    const [, reread] = queue({ error: { code: "23505" } }, { data: row({ id: 4 }) });
    expect(await insertHolding(supabase, 7, INPUT)).toMatchObject({ status: "duplicate", holding: { id: 4 } });
    expect(argsOf(reread, "eq")).toContainEqual(["client_idempotency_key", KEY]);
  });

  it("returns the code of any other error", async () => {
    queue({ error: { code: "23514" } });
    expect(await insertHolding(supabase, 7, INPUT)).toEqual({ status: "error", code: "23514" });
  });
});

describe("the price in the answer to a save", () => {
  afterEach(() => jest.useRealTimers());

  it("is waited for a second at most, and the page's as long as ever", async () => {
    queue({ data: row() }, { data: row({ quantity: 3 }) }, { data: PORTFOLIO }, { data: [row()] });
    await insertHolding(supabase, 7, INPUT);
    await updateHolding(supabase, 7, 5, { quantity: 3 });
    await loadPortfolioPayload(supabase, "user-1");
    expect(summariesMock.mock.calls).toEqual([[PRICE_WAIT_AFTER_WRITE_MS], [PRICE_WAIT_AFTER_WRITE_MS], [undefined]]);
  });

  it("does not hold up the save of a product we no longer follow either", async () => {
    jest.useFakeTimers();
    newestMock.mockReturnValue(new Promise(() => {}));
    queue({ data: row() });
    const saved = insertHolding(supabase, 7, INPUT);
    await jest.advanceTimersByTimeAsync(PRICE_WAIT_AFTER_WRITE_MS);
    expect(await Promise.race([saved, "still waiting"])).toMatchObject({
      status: "inserted", holding: { products: { usd_price: null, price_unavailable: true } },
    });
  });
});

describe("updateHolding", () => {
  it("is scoped to the caller's portfolio", async () => {
    const [update] = queue({ data: row({ quantity: 3 }) });
    expect(await updateHolding(supabase, 7, 5, { quantity: 3 })).toMatchObject({ status: "updated" });
    expect(argsOf(update, "eq")).toEqual([["id", 5], ["portfolio_id", 7]]);
  });

  it("distinguishes not found from an error", async () => {
    queue({ data: null });
    expect(await updateHolding(supabase, 7, 5, { quantity: 3 })).toEqual({ status: "not_found" });
    queue({ error: { code: "23514" } });
    expect(await updateHolding(supabase, 7, 5, { quantity: 3 })).toEqual({ status: "error", code: "23514" });
  });
});

describe("before migration 0051", () => {
  const missing = { error: { code: "PGRST204" } };

  it("still changes a price in USD, and refuses one in CAD", async () => {
    const [, retry] = queue(missing, { data: row() });
    const usd = { purchase_currency: "USD", purchase_price_usd: 5 } as const;
    expect(await updateHolding(supabase, 7, 5, usd)).toMatchObject({ status: "updated" });
    expect(argsOf(retry, "update")).toEqual([[{ purchase_price_usd: 5 }]]);

    queue(missing);
    const cad = { purchase_currency: "CAD", purchase_price_native: 5 } as const;
    expect(await updateHolding(supabase, 7, 5, cad)).toEqual({ status: "error", code: "PGRST204" });
  });
});

describe("deleteHolding", () => {
  it("reports whether a row was deleted", async () => {
    const [del] = queue({ data: [{ id: 5 }] });
    expect(await deleteHolding(supabase, 7, 5)).toEqual({ status: "deleted" });
    expect(argsOf(del, "eq")).toEqual([["id", 5], ["portfolio_id", 7]]);
    queue({ data: [] });
    expect(await deleteHolding(supabase, 7, 5)).toEqual({ status: "not_found" });
  });
});

describe("insertImportedHoldings", () => {
  const withKey = (n: number): NewHoldingInput => ({
    ...INPUT,
    client_idempotency_key: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  });
  const keyOf = (n: number) => withKey(n).client_idempotency_key;

  it("skips keys that already landed and repeats within one request", async () => {
    const [, insert] = queue({ data: [{ client_idempotency_key: keyOf(1) }] }, {});
    const outcomes = await insertImportedHoldings(supabase, 7, [withKey(1), withKey(2), withKey(2)]);
    expect(outcomes.map((o) => o.status)).toEqual(["duplicate", "imported", "duplicate"]);
    // A batch can mix rows in USD and in CAD: columns a row does not name keep their default.
    expect(argsOf(insert, "insert")).toEqual([[[{ portfolio_id: 7, ...withKey(2) }], { defaultToNull: false }]]);
  });

  it("falls back to single rows so one bad row cannot sink its neighbours", async () => {
    queue({ data: [] }, { error: { code: "23514" } }, {}, { error: { code: "23505" } }, { error: { code: "23514" } });
    expect(await insertImportedHoldings(supabase, 7, [withKey(1), withKey(2), withKey(3)])).toEqual([
      { status: "imported" },
      { status: "duplicate" },
      { status: "error", error: "A value is out of range" },
    ]);
  });

  it("stops asking once the portfolio is full", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => withKey(i));
    // Two lookups, a full batch, its first two rows one by one: the second does not fit.
    queue({ data: [] }, { data: [] }, { error: { code: "54000" } }, {}, { error: { code: "54000" } });
    const outcomes = await insertImportedHoldings(supabase, 7, rows);
    expect(outcomes[0]).toEqual({ status: "imported" });
    expect(new Set(outcomes.slice(1).map((o) => ("error" in o ? o.error : o.status)))).toEqual(
      new Set(["Your portfolio is full. It can hold 1,000 holdings, so delete some before you add more."])
    );
    expect(fromMock).toHaveBeenCalledTimes(5);
  });

  it("throws when the key lookup fails, so nothing is inserted twice", async () => {
    queue({ error: { code: "57014" } });
    await expect(insertImportedHoldings(supabase, 7, [withKey(1)])).rejects.toThrow("import_key_lookup_failed");
    expect(fromMock).toHaveBeenCalledTimes(1);
  });

  it("batches lookups by 100 and inserts by 50", async () => {
    const builders = queue({ data: [] }, { data: [] }, {}, {}, {});
    const rows = Array.from({ length: 120 }, (_, i) => withKey(i));
    const outcomes = await insertImportedHoldings(supabase, 7, rows);
    expect(outcomes.every((o) => o.status === "imported")).toBe(true);
    expect(builders.slice(0, 2).map((x) => (argsOf(x, "in")[0][1] as string[]).length)).toEqual([100, 20]);
    expect(builders.slice(2).map((x) => (argsOf(x, "insert")[0][0] as unknown[]).length)).toEqual([50, 50, 20]);
  });
});
