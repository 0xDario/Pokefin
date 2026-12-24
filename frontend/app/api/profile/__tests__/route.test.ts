/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { USERNAME_FORMAT_MESSAGE } from "../../../lib/validation";

const mockGetUser = jest.fn();
const mockUpdate = jest.fn();
const mockUpdateEq = jest.fn();
const mockUpdateSelect = jest.fn();
const mockUpdateMaybeSingle = jest.fn();
const mockFrom = jest.fn();

jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: (table: string) => mockFrom(table),
  }),
}));

import { PATCH } from "../route";

function patch(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost:3000/api/profile", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      "x-pokefin-request": "1",
      origin: "http://localhost:3000",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ROW = { id: "u1", username: "ash_k", email: "ash@example.com" };
const UPDATE_FAILED = { error: "Could not update username. Please try again." };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockGetUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
  mockFrom.mockReturnValue({ update: mockUpdate });
  mockUpdate.mockReturnValue({ eq: mockUpdateEq });
  mockUpdateEq.mockReturnValue({ select: mockUpdateSelect });
  mockUpdateSelect.mockReturnValue({ maybeSingle: mockUpdateMaybeSingle });
  mockUpdateMaybeSingle.mockResolvedValue({ data: ROW, error: null });
});

afterEach(() => jest.restoreAllMocks());

it.each([
  ["a missing CSRF header", { "x-pokefin-request": "0" }, 403],
  ["a foreign origin", { origin: "https://evil.example" }, 403],
  ["an oversized body", { "content-length": "5000" }, 413],
] as Array<[string, Record<string, string>, number]>)("rejects %s", async (_label, headers, status) => {
  expect((await PATCH(patch({ username: "ash_k" }, headers))).status).toBe(status);
  expect(mockGetUser).not.toHaveBeenCalled();
});

it.each(["{", "null"])("rejects the body %s", async (raw) => {
  expect((await PATCH(patch(raw))).status).toBe(400);
  expect(mockGetUser).not.toHaveBeenCalled();
});

it.each(["ab", "a".repeat(33), "bad name", "émile", 42])("rejects the username %p", async (username) => {
  const res = await PATCH(patch({ username }));
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: USERNAME_FORMAT_MESSAGE });
  expect(mockGetUser).not.toHaveBeenCalled();
});

it.each([
  ["401 without a session", new AuthSessionMissingError(), 401],
  ["503 when the session cannot be checked", new AuthRetryableFetchError("fetch failed", 0), 503],
])("answers %s", async (_label, error, status) => {
  mockGetUser.mockResolvedValue({ data: { user: null }, error });
  expect((await PATCH(patch({ username: "ash_k" }))).status).toBe(status);
  expect(mockFrom).not.toHaveBeenCalled();
});

it("updates only the caller's username", async () => {
  const res = await PATCH(patch({ username: "  ash_k  ", email: "x@evil.example", id: "u2" }));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ profile: ROW });
  expect(mockFrom).toHaveBeenCalledWith("profiles");
  expect(mockUpdate).toHaveBeenCalledWith({ username: "ash_k" });
  expect(mockUpdateEq).toHaveBeenCalledWith("id", "u1");
});

it.each([
  ["a taken name", { code: "23505" }, 409, { error: "Username is taken" }],
  ["the CHECK constraint", { code: "23514" }, 400, { error: USERNAME_FORMAT_MESSAGE }],
  ["anything else, without leaking it", { code: "XX000", message: "secret detail" }, 500, UPDATE_FAILED],
])("maps %s", async (_label, error, status, body) => {
  mockUpdateMaybeSingle.mockResolvedValue({ data: null, error });
  const res = await PATCH(patch({ username: "ash_k" }));
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(body);
});

it("answers 404 when the user has no profile row", async () => {
  mockUpdateMaybeSingle.mockResolvedValue({ data: null, error: null });
  const res = await PATCH(patch({ username: "ash_k" }));
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual(UPDATE_FAILED);
});
