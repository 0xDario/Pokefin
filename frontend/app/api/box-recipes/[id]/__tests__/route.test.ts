/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthSessionMissingError } from "@supabase/supabase-js";

const mockGetUser = jest.fn();
const mockFrom = jest.fn();

jest.mock("../../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: (table: string) => mockFrom(table),
  }),
}));

import { DELETE, PATCH } from "../route";

const USER = { id: "u1" };
const ROW = { id: 3, name: "ETB", share_code: "0123456789abcdef0123456789abcdef", is_public: true };

function builder(result: unknown) {
  const b: Record<string, jest.Mock> = {};
  for (const m of ["update", "delete", "eq"]) b[m] = jest.fn(() => b);
  // delete().eq().eq().select("id") is awaited directly; update(...).select(...) continues to maybeSingle().
  b.select = jest.fn(() => Object.assign(Promise.resolve(result), b));
  b.maybeSingle = jest.fn(() => Promise.resolve(result));
  return b;
}

function req(method: string, body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost:3000/api/box-recipes/3", {
    method,
    headers: {
      "content-type": "application/json",
      "x-pokefin-request": "1",
      origin: "http://localhost:3000",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
});

afterEach(() => jest.restoreAllMocks());

describe("PATCH /api/box-recipes/[id]", () => {
  it("writes only the fields sent: a Save never sends is_public or share_code (F055)", async () => {
    const b = builder({ data: ROW, error: null });
    mockFrom.mockReturnValue(b);
    const res = await PATCH(req("PATCH", { name: "Renamed", shareCode: "1" }), ctx("3"));
    expect(res.status).toBe(200);
    const written = b.update.mock.calls[0][0];
    expect(written.name).toBe("Renamed");
    expect(typeof written.updated_at).toBe("string");
    expect(written).not.toHaveProperty("is_public");
    expect(written).not.toHaveProperty("share_code");
    expect(b.eq).toHaveBeenCalledWith("id", 3);
    expect(b.eq).toHaveBeenCalledWith("user_id", "u1");
  });

  it("sends a visibility-only change as { is_public } plus updated_at", async () => {
    const b = builder({ data: ROW, error: null });
    mockFrom.mockReturnValue(b);
    await PATCH(req("PATCH", { isPublic: true }), ctx("3"));
    expect(Object.keys(b.update.mock.calls[0][0]).sort()).toEqual(["is_public", "updated_at"]);
  });

  it("returns 404 for a malformed id without querying", async () => {
    expect((await PATCH(req("PATCH", { name: "x" }), ctx("abc"))).status).toBe(404);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("returns 404 when no row matched (someone else's recipe or deleted)", async () => {
    mockFrom.mockReturnValue(builder({ data: null, error: null }));
    expect((await PATCH(req("PATCH", { name: "x" }), ctx("3"))).status).toBe(404);
  });

  it("rejects an empty update, a missing CSRF header and an anonymous caller", async () => {
    expect((await PATCH(req("PATCH", {}), ctx("3"))).status).toBe(400);
    expect((await PATCH(req("PATCH", { name: "x" }, { "x-pokefin-request": "" }), ctx("3"))).status).toBe(403);
    mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
    expect((await PATCH(req("PATCH", { name: "x" }), ctx("3"))).status).toBe(401);
  });
});

describe("PATCH of one version", () => {
  const SEEN = "2026-09-01T00:00:00.123456+00:00";
  const answers = (...results: unknown[]) => {
    const builders = results.map(builder);
    for (const b of builders) mockFrom.mockReturnValueOnce(b);
    return builders;
  };

  it("changes the version that the page has seen", async () => {
    const [b] = answers({ data: ROW, error: null });
    const res = await PATCH(req("PATCH", { name: "Renamed", updatedAt: SEEN }), ctx("3"));
    expect(res.status).toBe(200);
    expect(b.eq).toHaveBeenCalledWith("updated_at", SEEN);
    expect(b.update.mock.calls[0][0].updated_at).not.toBe(SEEN);
  });

  it("answers with the recipe as it is now when it was changed since", async () => {
    const [, read] = answers({ data: null, error: null }, { data: ROW, error: null });
    const res = await PATCH(req("PATCH", { name: "Renamed", updatedAt: SEEN }), ctx("3"));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "recipeChanged", recipe: ROW });
    expect(read.eq).toHaveBeenCalledWith("user_id", "u1");
  });

  it("writes nothing for a page that does not know the version", async () => {
    const [read] = answers({ data: ROW, error: null });
    const res = await PATCH(req("PATCH", { name: "Renamed", updatedAt: null }), ctx("3"));
    expect(res.status).toBe(409);
    expect(read.update).not.toHaveBeenCalled();
  });

  it("tells a deleted recipe and an outage from a change", async () => {
    answers({ data: null, error: null }, { data: null, error: null });
    expect((await PATCH(req("PATCH", { name: "x", updatedAt: SEEN }), ctx("3"))).status).toBe(404);
    answers({ data: null, error: null }, { data: null, error: { code: "XX000" } });
    expect((await PATCH(req("PATCH", { name: "x", updatedAt: SEEN }), ctx("3"))).status).toBe(500);
  });

  it.each(["yesterday", 5, "2026-09-01"])("refuses the version %p", async (updatedAt) => {
    expect((await PATCH(req("PATCH", { name: "x", updatedAt }), ctx("3"))).status).toBe(400);
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/box-recipes/[id]", () => {
  it("deletes the caller's row", async () => {
    const b = builder({ data: [{ id: 3 }], error: null });
    mockFrom.mockReturnValue(b);
    const res = await DELETE(req("DELETE"), ctx("3"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(b.eq).toHaveBeenCalledWith("user_id", "u1");
  });

  it("returns 404 when nothing was deleted", async () => {
    mockFrom.mockReturnValue(builder({ data: [], error: null }));
    expect((await DELETE(req("DELETE"), ctx("3"))).status).toBe(404);
  });

  it("requires the CSRF header", async () => {
    expect((await DELETE(req("DELETE", undefined, { "x-pokefin-request": "" }), ctx("3"))).status).toBe(403);
  });
});

it("changes nothing for an account the page does not show", async () => {
  const headers = { "x-pokefin-account": "u2" };
  for (const res of [
    await PATCH(req("PATCH", { name: "x" }, headers), ctx("3")),
    await DELETE(req("DELETE", undefined, headers), ctx("3")),
  ]) {
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("accountChanged");
  }
  expect(mockFrom).not.toHaveBeenCalled();
});
