/** @jest-environment node */
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";

const mockGetUser = jest.fn();
const mockMaybeSingle = jest.fn();
const mockEq = jest.fn();
const mockAbortSignal = jest.fn();
const mockSelect = jest.fn();
const mockFrom = jest.fn();

jest.mock("../../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
    from: (table: string) => mockFrom(table),
  }),
}));

const mockSetCookie = jest.fn();
let mockConfirmedCookie: string | undefined;
let mockChooseCookie: string | undefined;
let mockCookies: string[] = [];
jest.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => mockCookies.map((name) => ({ name })),
    get: (name: string) => {
      const value = { "pf-confirmed": mockConfirmedCookie, "pf-choose-password": mockChooseCookie }[name];
      return value ? { name, value } : undefined;
    },
    set: (...a: unknown[]) => mockSetCookie(...a),
  }),
}));

import { CHECK_TIMEOUT_MS } from "../../../../lib/authFetch";
import { SESSION_CHECK_LIMIT_MS } from "../../../../lib/authLimits";
import { GET } from "../route";

const USER = { id: "u1", email: "ash@example.com" };

beforeEach(() => {
  jest.clearAllMocks();
  mockConfirmedCookie = undefined;
  mockChooseCookie = undefined;
  mockCookies = ["sb-x-auth-token"];
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockFrom.mockReturnValue({ select: mockSelect });
  mockSelect.mockReturnValue({ eq: mockEq });
  mockEq.mockReturnValue({ abortSignal: mockAbortSignal });
  mockAbortSignal.mockReturnValue({ maybeSingle: mockMaybeSingle });
});

afterEach(() => jest.restoreAllMocks());

// Whoever signed out has no cookie left, and needs no explanation.
it.each([
  ["there is no session", ["sb-x-auth-token-code-verifier"], false],
  ["the session has ended, which removes its cookie", ["sb-x-auth-token.0"], true],
])("returns an authoritative anonymous answer when %s", async (_name, names, hadSession) => {
  mockCookies = names;
  mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ user: null, profile: null, hadSession });
  expect(mockSetCookie.mock.calls.map(([name, value]) => [name, value])).toEqual(
    hadSession ? names.map((name) => [name, ""]) : []
  );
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
  ["a project over its quota (402)", new AuthApiError("exceed_egress_quota", 402, undefined)],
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

it("answers without a slow profile before the browser gives up on the check", async () => {
  const timeout = jest.spyOn(AbortSignal, "timeout");
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  mockMaybeSingle.mockResolvedValue({ data: null, error: { code: "", message: "TimeoutError" } });
  expect(await (await GET()).json()).toMatchObject({ user: USER, profileError: true });
  const [ms] = timeout.mock.calls[0];
  expect(ms + CHECK_TIMEOUT_MS).toBeLessThan(SESSION_CHECK_LIMIT_MS);
  expect(mockAbortSignal).toHaveBeenCalledWith(timeout.mock.results[0].value);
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

describe("an address that was just confirmed", () => {
  beforeEach(() => mockGetUser.mockResolvedValue({ data: { user: USER }, error: null }));

  it.each([
    ["with the profile", { data: null, error: null }],
    ["when the profile cannot be read", { data: null, error: { code: "42501", message: "x" } }],
  ])("is reported once %s", async (_label, profile) => {
    mockConfirmedCookie = "u1";
    mockMaybeSingle.mockResolvedValue(profile);
    expect(await (await GET()).json()).toMatchObject({ user: USER, emailConfirmed: true });
    expect(mockSetCookie).toHaveBeenCalledWith(
      "pf-confirmed",
      "",
      expect.objectContaining({ maxAge: 0, path: "/api/auth/me" })
    );
  });

  it("is not reported to another account", async () => {
    mockConfirmedCookie = "u2";
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await (await GET()).json()).toEqual({ user: USER, profile: null });
  });

  it("is kept for later while the session cannot be checked", async () => {
    mockConfirmedCookie = "u1";
    mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("x", 503) });
    expect((await GET()).status).toBe(503);
    expect(mockSetCookie).not.toHaveBeenCalled();
  });
});

it("says until it is done that the owner of a new account must choose its password", async () => {
  mockGetUser.mockResolvedValue({ data: { user: USER }, error: null });
  mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  mockChooseCookie = "u1";
  for (let i = 0; i < 2; i++) {
    expect(await (await GET()).json()).toEqual({ user: USER, profile: null, mustChoosePassword: true });
  }
  expect(mockSetCookie).not.toHaveBeenCalled();
  mockChooseCookie = "u2";
  expect(await (await GET()).json()).toEqual({ user: USER, profile: null });
});
