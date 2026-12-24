/** @jest-environment node */
jest.mock("server-only", () => ({}));
// Same mock as WP05's portfolioRepo.test.ts: keeps the module-level Supabase
// client and next/cache out of this test.
jest.mock("../../serverMarketData", () => ({
  getCachedMarketProductSummaries: jest.fn(),
  fetchNewestPricedAtForProducts: jest.fn(),
}));
jest.mock("../../logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));

import { logSupabaseError } from "../../logger";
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
  rpcMock.mockResolvedValue({
    data: [
      { point_date: "2026-09-27", value: 10.5, priced_products: 1, held_products: 2 },
      { point_date: "2026-09-28", value: null, priced_products: 0, held_products: 2 },
    ],
    error: null,
  });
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

it.each(["PGRST202", "42883"])("reports rpc_missing for %s", async (code) => {
  rpcMock.mockResolvedValue({ data: null, error: { code, message: "missing" } });
  expect(await loadPortfolioHistory(supabase, "user-1", 30)).toEqual({ status: "rpc_missing" });
  expect(logSupabaseError).toHaveBeenCalledWith("portfolio_history_rpc_missing", expect.anything());
});

it("reports error for any other RPC failure", async () => {
  rpcMock.mockResolvedValue({ data: null, error: { code: "57014", message: "statement timeout" } });
  expect(await loadPortfolioHistory(supabase, "user-1", 30)).toEqual({ status: "error" });
});

it("throws when the portfolio lookup fails", async () => {
  fromMock.mockReturnValue(q({ error: { code: "XX000", message: "boom" } }));
  await expect(loadPortfolioHistory(supabase, "user-1", 30)).rejects.toThrow("portfolio_lookup_failed");
  expect(rpcMock).not.toHaveBeenCalled();
});
