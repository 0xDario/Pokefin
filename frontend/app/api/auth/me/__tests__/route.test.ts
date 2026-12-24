/** @jest-environment node */
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";

const mockGetUser = jest.fn();
const mockMaybeSingle = jest.fn();
const mockEq = jest.fn();
const mockSelect = jest.fn();
const mockFrom = jest.fn();

jest.mock("../../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: (table: string) => mockFrom(table),
  }),
}));

const mockSetCookie = jest.fn();
jest.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [{ name: "sb-x-auth-token" }], set: (...a: unknown[]) => mockSetCookie(...a) }),
}));

import { GET } from "../route";

const USER = { id: "u1", email: "ash@example.com" };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockFrom.mockReturnValue({ select: mockSelect });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockEq.mockReturnValue({ maybeSingle: mockMaybeSingle });
});

afterEach(() => jest.restoreAllMocks());

it("returns an authoritative anonymous answer when there is no session", async () => {
  mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ user: null, profile: null });
  expect(mockFrom).not.toHaveBeenCalled();
});

it("treats a rejected refresh token (4xx) as signed out", async () => {
  mockGetUser.mockResolvedValue({
    data: { user: null },
    error: new AuthApiError("Invalid Refresh Token", 400, "refresh_token_not_found"),
  });
  const res = await GET();
  expect(res.status).toBe(200);
  expect((await res.json()).user).toBeNull();
});

it.each([
  ["network failure", new AuthRetryableFetchError("fetch failed", 0)],
  ["GoTrue 503", new AuthRetryableFetchError("Service Unavailable", 503)],
  ["GoTrue 429", new AuthApiError("Too many requests", 429, "over_request_rate_limit")],
])("returns 503 (not signed out) on %s", async (_label, error) => {
  mockGetUser.mockResolvedValue({ data: { user: null }, error });
  const res = await GET();
  expect(res.status).toBe(503);
  expect(res.headers.get("cache-control")).toBe("no-store");
});

it("returns 503 when getUser throws", async () => {
  mockGetUser.mockRejectedValue(new Error("boom"));
  expect((await GET()).status).toBe(503);
});

it("returns the user and their profile read with the cookie client", async () => {
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  mockMaybeSingle.mockResolvedValue({
    data: { id: "u1", username: "ash", email: "ash@example.com" },
    error: null,
  });
  const res = await GET();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    user: USER,
    profile: { id: "u1", username: "ash", email: "ash@example.com" },
  });
  expect(mockFrom).toHaveBeenCalledWith("profiles");
  expect(mockSelect).toHaveBeenCalledWith("id, username, email");
  expect(mockEq).toHaveBeenCalledWith("id", "u1");
});

it("flags a failed profile read without dropping the user", async () => {
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  mockMaybeSingle.mockResolvedValue({ data: null, error: { code: "42501", message: "permission denied" } });
  const body = await (await GET()).json();
  expect(body).toEqual({ user: USER, profile: null, profileError: true });
  expect(JSON.stringify(body)).not.toContain("permission denied");
});

it("returns profile null (no flag) when the row does not exist", async () => {
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  expect(await (await GET()).json()).toEqual({ user: USER, profile: null });
});

it("says so when the account was deleted, and forgets its session", async () => {
  mockGetUser.mockResolvedValue({
    data: { user: null },
    error: new AuthApiError("x", 403, "user_not_found"),
  });
  const res = await GET();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ user: null, profile: null, accountGone: true });
  expect(mockSetCookie).toHaveBeenCalledWith("sb-x-auth-token", "", expect.objectContaining({ maxAge: 0 }));
});
