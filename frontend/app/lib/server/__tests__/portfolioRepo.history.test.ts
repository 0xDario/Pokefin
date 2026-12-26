/** @jest-environment node */
jest.mock("server-only", () => ({}));
// Same mock as WP05's portfolioRepo.test.ts: keeps the module-level Supabase
// client and next/cache out of this test.
jest.mock("../../serverMarketData", () => ({
  getCurrentMarketProductSummaries: jest.fn(),
  fetchNewestPricedAtForProducts: jest.fn(),
}));
jest.mock("../dailyRates", () => ({ loadDailyRates: jest.fn() }));
jest.mock("../../logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));

import { loadPortfolioHistory } from "../portfolioRepo";

type Result = { data?: unknown; error?: { code?: string; message?: string } | null };

/** Every method returns the builder; awaiting it resolves to `result`. */
function q(result: Result) {
  const builder: Record<string | symbol, unknown> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          const settled = Promise.resolve({ data: null, error: null, ...result });
          return settled.then.bind(settled);
        }
        return () => builder;
      },
    }
  );
  return builder;
}

const fromMock = jest.fn();
const rpcMock = jest.fn();
const supabase = { from: fromMock, rpc: rpcMock } as never;

beforeEach(() => {
  jest.clearAllMocks();
  fromMock.mockReturnValue(q({ data: { id: 7 } }));
});

it("calls the RPC with the caller's portfolio id and maps the rows", async () => {
  rpcMock.mockReturnValue(q({
    data: [
      { point_date: "2026-09-27", value: 10.5, priced_products: 1, held_products: 2 },
      { point_date: "2026-09-28", value: null, priced_products: 0, held_products: 2 },
    ],
  }));
  const result = await loadPortfolioHistory(supabase, "user-1", 30);
  expect(rpcMock).toHaveBeenCalledWith("get_portfolio_history", { p_portfolio_id: 7, p_days: 30 });
  expect(result).toEqual({
    status: "ok",
    points: [
      { date: "2026-09-27", value: 10.5, priced_products: 1, held_products: 2 },
      { date: "2026-09-28", value: null, priced_products: 0, held_products: 2 },
    ],
  });
});

it("returns no points and skips the RPC when the user has no portfolio", async () => {
  fromMock.mockReturnValue(q({ data: null }));
  expect(await loadPortfolioHistory(supabase, "user-1", 30)).toEqual({ status: "ok", points: [] });
  expect(rpcMock).not.toHaveBeenCalled();
});

it("reads a history longer than one answer to its end", async () => {
  const days = (count: number) => ({ data: Array.from({ length: count }, () => ({ point_date: "2026-09-27", value: 1 })) });
  rpcMock.mockReturnValueOnce(q(days(1000))).mockReturnValueOnce(q(days(96)));
  const result = await loadPortfolioHistory(supabase, "user-1", 30);
  expect(result.status === "ok" && result.points).toHaveLength(1096);
});

describe("the ALL range", () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const daysAsked = async (firstDay: { data?: unknown; error?: unknown }) => {
    rpcMock.mockImplementation((name: string) =>
      q(name === "get_portfolio_first_day" ? (firstDay as Result) : { data: [] })
    );
    await loadPortfolioHistory(supabase, "user-1", "all");
    return rpcMock.mock.calls.at(-1)![1].p_days;
  };

  it("goes back to the first day with a price, and a week at least", async () => {
    expect(await daysAsked({ data: daysAgo(547) })).toBe(547);
    expect(rpcMock).toHaveBeenCalledWith("get_portfolio_first_day", { p_portfolio_id: 7 });
    expect(await daysAsked({ data: daysAgo(0) })).toBe(7);
    expect(await daysAsked({ data: null })).toBe(7);
  });

  it("is one year before migration 0052, and an error when the first day cannot be read", async () => {
    expect(await daysAsked({ error: { code: "PGRST202" } })).toBe(365);
    await expect(daysAsked({ error: { code: "57014" } })).rejects.toThrow("portfolio_first_day_failed");
  });
});

it("reports error when the RPC fails", async () => {
  rpcMock.mockReturnValue(q({ error: { code: "57014", message: "statement timeout" } }));
  expect(await loadPortfolioHistory(supabase, "user-1", 30)).toEqual({ status: "error" });
});

it("throws when the portfolio lookup fails", async () => {
  fromMock.mockReturnValue(q({ error: { code: "XX000", message: "boom" } }));
  await expect(loadPortfolioHistory(supabase, "user-1", 30)).rejects.toThrow("portfolio_lookup_failed");
  expect(rpcMock).not.toHaveBeenCalled();
});
