/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthRetryableFetchError } from "@supabase/supabase-js";

const getUser = jest.fn();
jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({ auth: { getUser } }),
}));
jest.mock("../../../lib/server/portfolioRepo", () => ({
  loadPortfolioHistory: jest.fn(),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));

import { loadPortfolioHistory } from "../../../lib/server/portfolioRepo";
import { GET } from "../history/route";

const loadMock = loadPortfolioHistory as jest.Mock;
const POINTS = [
  { date: "2026-09-27", value: 120.5, priced_products: 2, held_products: 3 },
  { date: "2026-09-28", value: null, priced_products: 0, held_products: 3 },
];

function req(query: string, headers: Record<string, string> = { "x-pokefin-request": "1" }) {
  return new NextRequest(`https://pokefin.ca/api/portfolio/history${query}`, { method: "GET", headers });
}

beforeEach(() => {
  jest.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
  loadMock.mockResolvedValue({ status: "ok", points: POINTS });
});

it("403 without the app header, before any auth work", async () => {
  const res = await GET(req("?days=30", {}));
  expect(res.status).toBe(403);
  expect(getUser).not.toHaveBeenCalled();
});

it.each(["", "?days=", "?days=0", "?days=367", "?days=abc", "?days=7.5", "?days=-1", "?days=1e2", "?days=99999"])(
  "400 for %p without calling the repo",
  async (query) => {
    const res = await GET(req(query));
    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(loadMock).not.toHaveBeenCalled();
  }
);

it("401 without a user; the repo is not called", async () => {
  getUser.mockResolvedValue({ data: { user: null }, error: null });
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(401);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(loadMock).not.toHaveBeenCalled();
});

it("503, not 401, when the auth service could not answer", async () => {
  getUser.mockResolvedValue({
    data: { user: null },
    error: new AuthRetryableFetchError("fetch failed", 0),
  });
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(503);
  expect(loadMock).not.toHaveBeenCalled();
});

it("200 with the points, no origin header needed, and no-store", async () => {
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ points: POINTS });
  expect(loadMock).toHaveBeenCalledWith(expect.anything(), "user-1", 30);
});

it("accepts the largest UI window (365) and the cap (366)", async () => {
  expect((await GET(req("?days=365"))).status).toBe(200);
  expect((await GET(req("?days=366"))).status).toBe(200);
});

it("501 when the RPC is not deployed", async () => {
  loadMock.mockResolvedValue({ status: "rpc_missing" });
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(501);
  expect(res.headers.get("cache-control")).toBe("no-store");
});

it("500 when the RPC fails", async () => {
  loadMock.mockResolvedValue({ status: "error" });
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Failed to load portfolio history" });
});

it("500 when the repo throws", async () => {
  loadMock.mockRejectedValue(new Error("portfolio_lookup_failed"));
  const res = await GET(req("?days=30"));
  expect(res.status).toBe(500);
});
