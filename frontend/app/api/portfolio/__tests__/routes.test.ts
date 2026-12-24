/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthRetryableFetchError } from "@supabase/supabase-js";

const mockGetUser = jest.fn();
jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({ auth: { getUser: () => mockGetUser() } }),
}));
jest.mock("../../../lib/server/portfolioRepo", () => ({
  loadPortfolioPayload: jest.fn(),
  getOrCreatePortfolio: jest.fn(),
  findPortfolioId: jest.fn(),
  insertHolding: jest.fn(),
  updateHolding: jest.fn(),
  deleteHolding: jest.fn(),
  insertImportedHoldings: jest.fn(),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));

import { QUANTITY_MESSAGE } from "../../../lib/portfolioInput";
import * as repo from "../../../lib/server/portfolioRepo";
import { GET } from "../route";
import { POST as postHolding } from "../holdings/route";
import { PATCH, DELETE } from "../holdings/[id]/route";
import { POST as postImport } from "../import/route";

const USER = { id: "user-1" };
const PORTFOLIO = { id: 7, user_id: "user-1", name: "My Portfolio", created_at: "", updated_at: "" };
const KEY = "0b7c8f2e-3a1d-4c5e-9f6a-7b8c9d0e1f2a";
const VALID = {
  product_id: 42,
  quantity: 2,
  purchase_price_usd: 100,
  purchase_date: "2026-01-15",
  notes: null,
  client_idempotency_key: KEY,
};

/** Pass a header as null to leave it out (for example `{ origin: null }`). */
function req(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string | null> } = {}
) {
  const merged: Record<string, string | null> = {
    "x-pokefin-request": "1",
    origin: "https://pokefin.ca",
    "content-type": "application/json",
    ...init.headers,
  };
  const headers = Object.fromEntries(
    Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null)
  );
  return new NextRequest(`https://pokefin.ca${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  (repo.getOrCreatePortfolio as jest.Mock).mockResolvedValue(PORTFOLIO);
  (repo.findPortfolioId as jest.Mock).mockResolvedValue(7);
});

const mocked = repo as unknown as Record<keyof typeof repo, jest.Mock>;
const HOLDING = { id: 5, product_id: 42 };
const NO_HEADER = { "x-pokefin-request": null };

async function expectAnswer(res: Response, status: number, body?: unknown) {
  expect(res.status).toBe(status);
  if (status !== 403 && status !== 413) expect(res.headers.get("cache-control")).toBe("no-store");
  if (body !== undefined) expect(await res.json()).toEqual(body);
}
function expectRepoUntouched() {
  for (const fn of Object.values(mocked)) if (jest.isMockFunction(fn)) expect(fn).not.toHaveBeenCalled();
}

const ROUTES: Array<[string, (headers?: Record<string, string | null>) => Promise<Response>]> = [
  ["GET /portfolio", (headers) => GET(req("/api/portfolio", { headers }))],
  ["POST /holdings", (headers) => postHolding(req("/api/portfolio/holdings", { method: "POST", body: VALID, headers }))],
  ["PATCH /holdings/5", (headers) => PATCH(req("/api/portfolio/holdings/5", { method: "PATCH", body: { quantity: 3 }, headers }), ctx("5"))],
  ["DELETE /holdings/5", (headers) => DELETE(req("/api/portfolio/holdings/5", { method: "DELETE", headers }), ctx("5"))],
  ["POST /import", (headers) => postImport(req("/api/portfolio/import", { method: "POST", body: { rows: [VALID] }, headers }))],
];

describe.each(ROUTES)("%s gates", (name, call) => {
  it("needs the app header", async () => {
    await expectAnswer(await call(NO_HEADER), 403);
    expectRepoUntouched();
  });

  it("answers 401 without a session", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    await expectAnswer(await call(), 401, { error: "Unauthorized" });
    expectRepoUntouched();
  });

  it("answers 503, not 401, when the auth service cannot answer", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 0) });
    await expectAnswer(await call(), 503);
    mockGetUser.mockRejectedValue(new Error("boom"));
    await expectAnswer(await call(), 503);
    expectRepoUntouched();
  });

  // The import route is another change.
  if (!name.includes("/import")) {
    it("refuses when the page shows another account than the session's", async () => {
      const res = await call({ "x-pokefin-account": "user-2" });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("accountChanged");
      expectRepoUntouched();
    });
  }

  if (!name.startsWith("GET")) {
    it("refuses a foreign origin", async () => {
      await expectAnswer(await call({ origin: "https://evil.example" }), 403);
      expectRepoUntouched();
    });
  }
});

describe("GET /api/portfolio", () => {
  it("works without Origin, which browsers omit on same-origin GETs", async () => {
    mocked.loadPortfolioPayload.mockResolvedValue({ portfolio: PORTFOLIO, holdings: [HOLDING] });
    await expectAnswer(await GET(req("/api/portfolio", { headers: { origin: null } })), 200, {
      portfolio: PORTFOLIO,
      holdings: [HOLDING],
    });
    expect(mocked.loadPortfolioPayload).toHaveBeenCalledWith(expect.anything(), "user-1");
  });

  it("answers 500 when the load fails or throws", async () => {
    mocked.loadPortfolioPayload.mockResolvedValue(null);
    await expectAnswer(await GET(req("/api/portfolio")), 500, { error: "Failed to load portfolio" });
    mocked.loadPortfolioPayload.mockRejectedValue(new Error("secret detail"));
    await expectAnswer(await GET(req("/api/portfolio")), 500, { error: "Failed to load portfolio" });
  });
});

describe("POST /api/portfolio/holdings", () => {
  const post = (body: unknown, headers?: Record<string, string | null>) =>
    postHolding(req("/api/portfolio/holdings", { method: "POST", body, headers }));

  it("rejects an oversized body", async () => {
    await expectAnswer(await post(VALID, { "content-length": "9000" }), 413);
  });

  it("rejects malformed JSON", async () => {
    const bad = new NextRequest("https://pokefin.ca/api/portfolio/holdings", {
      method: "POST",
      headers: { "x-pokefin-request": "1", origin: "https://pokefin.ca" },
      body: "{",
    });
    await expectAnswer(await postHolding(bad), 400, { error: "Invalid body" });
  });

  it.each([
    ["a bad idempotency key", { client_idempotency_key: "abc" }],
    ["a future date", { purchase_date: "2999-01-01" }],
  ])("rejects %s", async (_label, change) => {
    await expectAnswer(await post({ ...VALID, ...change }), 400);
    expect(mocked.insertHolding).not.toHaveBeenCalled();
  });

  it.each([
    ["inserted", 201],
    ["duplicate", 200],
  ])("answers %s with %d", async (status, code) => {
    mocked.insertHolding.mockResolvedValue({ status, holding: HOLDING });
    await expectAnswer(await post(VALID), code, { status, holding: HOLDING });
  });

  it("ignores a portfolio_id sent by the client", async () => {
    mocked.insertHolding.mockResolvedValue({ status: "inserted", holding: HOLDING });
    await post({ ...VALID, portfolio_id: 999 });
    expect(mocked.insertHolding).toHaveBeenCalledWith(expect.anything(), 7, VALID);
  });

  it.each([
    ["23514", 400],
    ["XX000", 500],
  ])("maps database error %s to %d", async (code, status) => {
    mocked.insertHolding.mockResolvedValue({ status: "error", code });
    await expectAnswer(await post(VALID), status);
  });
});

describe("PATCH /api/portfolio/holdings/[id]", () => {
  const patch = (body: unknown, id = "5") =>
    PATCH(req(`/api/portfolio/holdings/${id}`, { method: "PATCH", body }), ctx(id));

  it.each(["abc", "0", "-1"])("rejects id %p", async (id) => {
    await expectAnswer(await patch({ quantity: 3 }, id), 400, { error: "Invalid holding id" });
  });

  it("rejects an empty update", async () => {
    await expectAnswer(await patch({}), 400, { error: "Nothing to update" });
  });

  it("forwards only editable fields", async () => {
    mocked.updateHolding.mockResolvedValue({ status: "updated", holding: HOLDING });
    await expectAnswer(await patch({ quantity: 3, portfolio_id: 9, client_idempotency_key: KEY }), 200, { holding: HOLDING });
    expect(mocked.updateHolding).toHaveBeenCalledWith(expect.anything(), 7, 5, { quantity: 3 });
  });

  it("answers 404 without a portfolio or without that holding", async () => {
    mocked.updateHolding.mockResolvedValue({ status: "not_found" });
    await expectAnswer(await patch({ quantity: 3 }), 404);
    mocked.findPortfolioId.mockResolvedValue(null);
    await expectAnswer(await patch({ quantity: 3 }), 404);
  });

  it("answers 500 when the lookup fails", async () => {
    mocked.findPortfolioId.mockRejectedValue(new Error("portfolio_lookup_failed"));
    await expectAnswer(await patch({ quantity: 3 }), 500);
  });
});

describe("DELETE /api/portfolio/holdings/[id]", () => {
  const del = (id = "5") => DELETE(req(`/api/portfolio/holdings/${id}`, { method: "DELETE" }), ctx(id));

  it("deletes within the caller's portfolio", async () => {
    mocked.deleteHolding.mockResolvedValue({ status: "deleted" });
    await expectAnswer(await del(), 200, { ok: true });
    expect(mocked.deleteHolding).toHaveBeenCalledWith(expect.anything(), 7, 5);
  });

  it("rejects a bad id and reports a missing holding", async () => {
    await expectAnswer(await del("abc"), 400);
    mocked.deleteHolding.mockResolvedValue({ status: "not_found" });
    await expectAnswer(await del(), 404);
  });
});

describe("POST /api/portfolio/import", () => {
  const post = (body: unknown) => postImport(req("/api/portfolio/import", { method: "POST", body }));

  it("rejects empty and oversized batches", async () => {
    await expectAnswer(await post({ rows: [] }), 400);
    await expectAnswer(await post({ rows: Array(251).fill(VALID) }), 400);
  });

  it("reports an invalid row without failing the others", async () => {
    mocked.insertImportedHoldings.mockResolvedValue([{ status: "imported" }, { status: "duplicate" }]);
    await expectAnswer(await post({ rows: [VALID, { ...VALID, quantity: 0 }, VALID] }), 200, {
      results: [
        { index: 0, status: "imported" },
        { index: 1, status: "error", error: QUANTITY_MESSAGE },
        { index: 2, status: "duplicate" },
      ],
    });
    expect(mocked.insertImportedHoldings).toHaveBeenCalledWith(expect.anything(), 7, [VALID, VALID]);
  });

  it("answers 500 when the insert throws", async () => {
    mocked.insertImportedHoldings.mockRejectedValue(new Error("secret detail"));
    await expectAnswer(await post({ rows: [VALID] }), 500, { error: "Import failed. Please try again." });
  });
});
