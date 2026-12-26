/** @jest-environment node */
import { NextRequest } from "next/server";
import {
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";

const mockGetUser = jest.fn();
const mockFrom = jest.fn();

jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: (table: string) => mockFrom(table),
  }),
}));

import { GET, POST } from "../route";
import { BOX_RECIPE_COLUMNS, recipeCursorQuery } from "../../../lib/boxRecipes";

const USER = { id: "u1", email: "ash@example.com" };
const ROW = {
  id: 3,
  name: "ETB",
  retail_price: 59.99,
  promo_value: 5,
  packs: [{ set_id: 7, quantity: 9 }],
  currency: "CAD",
  share_code: null,
  is_public: false,
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};
const BODY = {
  name: "ETB",
  retailPrice: 59.99,
  promoValue: 5,
  packs: [{ setId: 7, quantity: 9 }],
  currency: "CAD",
};

/** A chainable query builder whose terminal call resolves to `result`. */
function builder(result: unknown) {
  const b: Record<string, jest.Mock> = {};
  for (const m of ["select", "eq", "or", "order", "insert", "update", "delete"]) {
    b[m] = jest.fn(() => b);
  }
  b.limit = jest.fn(() => Promise.resolve(result));
  b.single = jest.fn(() => Promise.resolve(result));
  b.maybeSingle = jest.fn(() => Promise.resolve(result));
  return b;
}

function get(headers: Record<string, string> = { "x-pokefin-request": "1" }, query = "") {
  return new NextRequest(`http://localhost:3000/api/box-recipes${query}`, { headers });
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost:3000/api/box-recipes", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pokefin-request": "1",
      origin: "http://localhost:3000",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
});

afterEach(() => jest.restoreAllMocks());

describe("GET /api/box-recipes", () => {
  it("lists the caller's recipes with an explicit column list and a limit", async () => {
    const b = builder({ data: [ROW], count: 1, error: null });
    mockFrom.mockReturnValue(b);
    const res = await GET(get());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ recipes: [ROW], remaining: 0 });
    expect(mockFrom).toHaveBeenCalledWith("box_recipes");
    expect(b.select).toHaveBeenCalledWith(BOX_RECIPE_COLUMNS, { count: "exact" });
    expect(b.eq).toHaveBeenCalledWith("user_id", "u1");
    expect(b.order).toHaveBeenCalledWith("updated_at", { ascending: false });
    expect(b.limit).toHaveBeenCalledWith(100);
    expect(b.or).not.toHaveBeenCalled();
  });

  const HEADERS = { "x-pokefin-request": "1" };

  it("gives the page after a recipe, and says how many are left (box-14)", async () => {
    const b = builder({ data: [ROW], count: 11, error: null });
    mockFrom.mockReturnValue(b);
    const last = { ...ROW, updated_at: "2026-09-01T00:00:00.123456+00:00" };
    const res = await GET(get(HEADERS, `?${recipeCursorQuery(last)}`));
    expect(await res.json()).toEqual({ recipes: [ROW], remaining: 10 });
    expect(b.or).toHaveBeenCalledWith(
      'updated_at.lt."2026-09-01T00:00:00.123456+00:00",and(updated_at.eq."2026-09-01T00:00:00.123456+00:00",id.lt.3)'
    );
  });

  it.each([
    "?before=2026-09-01T00:00:00Z",
    "?beforeId=3",
    `?beforeId=3&before=${encodeURIComponent('2026-09-01T00:00:00Z",user_id.neq."x')}`,
    "?beforeId=3)&before=2026-09-01T00:00:00Z",
  ])("refuses the cursor %s", async (query) => {
    expect((await GET(get(HEADERS, query))).status).toBe(400);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("refuses to hand out the recipes of an account the page does not show", async () => {
    const res = await GET(get({ ...HEADERS, "x-pokefin-account": "u2" }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("accountChanged");
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("requires the app header but not Origin (browsers omit Origin on same-origin GET)", async () => {
    mockFrom.mockReturnValue(builder({ data: [], error: null }));
    expect((await GET(get({}))).status).toBe(403);
    expect((await GET(get({ "x-pokefin-request": "1" }))).status).toBe(200);
  });

  it("returns 401 when there is no session", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
    expect((await GET(get())).status).toBe(401);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("returns 503, not 401, when auth is unreachable", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 0) });
    expect((await GET(get())).status).toBe(503);
  });

  it("hides database error text", async () => {
    mockFrom.mockReturnValue(builder({ data: null, error: { code: "XX000", message: "secret detail" } }));
    const res = await GET(get());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret detail");
  });
});

describe("POST /api/box-recipes", () => {
  it("rejects a request without the CSRF header or from another origin", async () => {
    expect((await POST(post(BODY, { "x-pokefin-request": "" }))).status).toBe(403);
    expect((await POST(post(BODY, { origin: "https://evil.example" }))).status).toBe(403);
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("rejects an oversized body", async () => {
    expect((await POST(post(BODY, { "content-length": "20000" }))).status).toBe(413);
  });

  it("rejects malformed JSON and invalid recipes before touching auth", async () => {
    expect((await POST(post("{"))).status).toBe(400);
    expect((await POST(post({ ...BODY, currency: "EUR" }))).status).toBe(400);
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("inserts with the caller's user_id and ignores client share fields", async () => {
    const b = builder({ data: ROW, error: null });
    mockFrom.mockReturnValue(b);
    const res = await POST(
      post({ ...BODY, shareCode: "1", share_code: "1", user_id: "other", isPublic: false })
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ recipe: ROW });
    expect(b.insert).toHaveBeenCalledWith({
      name: "ETB",
      retail_price: 59.99,
      promo_value: 5,
      packs: [{ set_id: 7, quantity: 9 }],
      currency: "CAD",
      is_public: false,
      user_id: "u1",
    });
    expect(b.select).toHaveBeenCalledWith(BOX_RECIPE_COLUMNS);
  });

  it("maps a CHECK violation to 400 and anything else to a fixed 500", async () => {
    mockFrom.mockReturnValue(builder({ data: null, error: { code: "23514", message: "violates check" } }));
    expect((await POST(post(BODY))).status).toBe(400);
    mockFrom.mockReturnValue(builder({ data: null, error: { code: "54000", message: "box_recipes row limit" } }));
    const full = await POST(post(BODY));
    expect(full.status).toBe(400);
    expect(await full.json()).toEqual({
      error: "You can save up to 100 recipes. Delete one you no longer need, then save again.",
      code: "recipeLimit",
    });
    mockFrom.mockReturnValue(builder({ data: null, error: { code: "XX000", message: "secret detail" } }));
    const res = await POST(post(BODY));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not save recipe. Please try again." });
  });

  describe("from a share link", () => {
    const CODE = "c".repeat(32);

    it("makes no copy of the caller's own recipe, and hands that one out", async () => {
      const own = { ...ROW, share_code: CODE, is_public: true };
      const read = builder({ data: own, error: null });
      mockFrom.mockReturnValue(read);
      const res = await POST(post({ ...BODY, sharedCode: CODE }));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "recipeChanged", recipe: own });
      expect(read.eq.mock.calls).toEqual([["user_id", "u1"], ["share_code", CODE]]);
      expect(read.insert).not.toHaveBeenCalled();
    });

    it("saves a friend's as a new one, and nothing when it cannot tell whose it is", async () => {
      const insert = builder({ data: ROW, error: null });
      mockFrom.mockReturnValueOnce(builder({ data: null, error: null })).mockReturnValueOnce(insert);
      expect((await POST(post({ ...BODY, sharedCode: CODE }))).status).toBe(201);
      expect(insert.insert.mock.calls[0][0]).not.toHaveProperty("share_code");

      const failed = builder({ data: null, error: { code: "57014" } });
      mockFrom.mockReturnValueOnce(failed);
      expect((await POST(post({ ...BODY, sharedCode: CODE }))).status).toBe(500);
      expect(failed.insert).not.toHaveBeenCalled();
    });

    it("saves also from an address that names no recipe", async () => {
      const insert = builder({ data: ROW, error: null });
      mockFrom.mockReturnValueOnce(insert);
      expect((await POST(post({ ...BODY, sharedCode: "no-code" }))).status).toBe(201);
      expect(insert.insert).toHaveBeenCalled();
    });
  });

  describe("with an idempotency key (resilience-20)", () => {
    const KEY = "0b9f7a52-3c3f-4b54-9a63-2f6f0f3a1c11";
    /** Answers one insert after the other, then the update. */
    const answers = (...results: unknown[]) => {
      const builders = results.map(builder);
      for (const b of builders) mockFrom.mockReturnValueOnce(b);
      return builders;
    };

    it("stores the key with the recipe", async () => {
      const [insert] = answers({ data: ROW, error: null });
      expect((await POST(post({ ...BODY, idempotencyKey: KEY }))).status).toBe(201);
      expect(insert.insert.mock.calls[0][0]).toMatchObject({ client_idempotency_key: KEY });
    });

    it("updates the recipe that an earlier attempt saved, and leaves its sharing alone", async () => {
      const [, update] = answers({ data: null, error: { code: "23505" } }, { data: ROW, error: null });
      const res = await POST(post({ ...BODY, idempotencyKey: KEY }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ recipe: ROW });
      expect(update.update.mock.calls[0][0]).toMatchObject({ name: "ETB", currency: "CAD" });
      expect(update.update.mock.calls[0][0]).not.toHaveProperty("is_public");
      expect(update.eq).toHaveBeenCalledWith("user_id", "u1");
      expect(update.eq).toHaveBeenCalledWith("client_idempotency_key", KEY);
    });

    it("does not overwrite that recipe when it was changed since, for a page that can ask", async () => {
      const changed = { ...ROW, name: "Changed", updated_at: "2026-09-01T00:05:00Z" };
      const duplicate = { data: null, error: { code: "23505" } };
      const [, read] = answers(duplicate, { data: changed, error: null });
      const res = await POST(post({ ...BODY, idempotencyKey: KEY, updatedAt: null }));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "recipeChanged", recipe: changed });
      expect(read.eq).toHaveBeenCalledWith("user_id", "u1");
      expect(read.eq).toHaveBeenCalledWith("client_idempotency_key", KEY);
      expect(mockFrom).toHaveBeenCalledTimes(2);

      answers(duplicate, { data: ROW, error: null }, { data: ROW, error: null });
      expect((await POST(post({ ...BODY, idempotencyKey: KEY, updatedAt: null }))).status).toBe(200);
      answers(duplicate, { data: null, error: { code: "XX000" } });
      expect((await POST(post({ ...BODY, idempotencyKey: KEY, updatedAt: null }))).status).toBe(500);
    });

    it.each(["PGRST204", "42703"])("saves without it before migration 0050 (%s)", async (code) => {
      const [, second] = answers({ data: null, error: { code } }, { data: ROW, error: null });
      expect((await POST(post({ ...BODY, idempotencyKey: KEY }))).status).toBe(201);
      expect(second.insert.mock.calls[0][0]).not.toHaveProperty("client_idempotency_key");
    });

    it("refuses a key that is not one", async () => {
      expect((await POST(post({ ...BODY, idempotencyKey: "x" }))).status).toBe(400);
      expect(mockGetUser).not.toHaveBeenCalled();
    });
  });
});
