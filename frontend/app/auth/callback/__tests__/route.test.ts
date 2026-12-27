/** @jest-environment node */
import { NextRequest } from "next/server";
import {
  AuthApiError,
  AuthPKCECodeVerifierMissingError,
  AuthRetryableFetchError,
} from "@supabase/supabase-js";

jest.mock("server-only", () => ({}));

const mockExchange = jest.fn();
const mockUpdateUser = jest.fn();
let mockCookieMethods: {
  setAll: (c: Array<{ name: string; value: string; options: object }>, h: Record<string, string>) => void;
} | null = null;

jest.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: typeof mockCookieMethods }) => {
    mockCookieMethods = opts.cookies;
    return {
      auth: {
        exchangeCodeForSession: (code: string, options?: { flowId?: string }) =>
          mockExchange(code, options),
        updateUser: (args: unknown) => mockUpdateUser(args),
      },
    };
  },
}));

import { GET } from "../route";

const get = (qs: string) => GET(new NextRequest(`https://pokefin.ca/auth/callback${qs}`));
const ok = (redirectType: string | null = null) => ({
  data: { user: {}, session: {}, redirectType },
  error: null,
});

beforeEach(() => jest.clearAllMocks());

it("sends a recovery link to the reset form and sets HttpOnly cookies", async () => {
  mockExchange.mockImplementation(async () => {
    mockCookieMethods!.setAll(
      [{ name: "sb-test-auth-token", value: "v", options: {} }],
      { "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0" }
    );
    return ok("recovery");
  });
  const res = await get("?code=abc&next=/auth/reset-password");
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toBe("https://pokefin.ca/auth/reset-password");
  expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
  expect(res.headers.get("cache-control")).toMatch(/no-store/);
});

describe("where the callback lands", () => {
  const RESET = "next=/auth/reset-password";
  const failed = (error: unknown) => ({ data: { user: null, session: null, redirectType: null }, error });
  const noVerifier = failed(new AuthPKCECodeVerifierMissingError());
  const wrongVerifier = failed(new AuthApiError("x", 400, "bad_code_verifier"));
  const unknownCode = failed(new AuthApiError("x", 404, "flow_state_not_found"));
  const outage = failed(new AuthRetryableFetchError("x", 503));
  const cases: Array<[string, unknown, string]> = [
    ["?code=abc", ok("recovery"), "/auth/reset-password"],
    ["?code=abc&next=/portfolio", ok(), "/portfolio"],
    ["?code=abc&next=//evil.example", ok(), "/"],
    [`?code=abc&${RESET}`, noVerifier, "/auth/reset-password?error=other_browser"],
    [`?code=abc&${RESET}`, wrongVerifier, "/auth/reset-password?error=other_browser"],
    [`?code=abc&${RESET}`, unknownCode, "/auth/reset-password?error=auth_link"],
    [`?code=abc&${RESET}`, outage, "/auth/reset-password?error=unavailable"],
    [`?code=abc&${RESET}`, failed(new AuthApiError("exceed_egress_quota", 402, undefined)), "/auth/reset-password?error=unavailable"],
    // The auth service confirmed the address before it sent the visitor here.
    ["?code=abc&next=/", noVerifier, "/auth/login?notice=confirmed"],
    ["?code=abc&next=/", wrongVerifier, "/auth/login?notice=confirmed"],
    ["?code=abc&next=/", unknownCode, "/auth/login?error=auth_link"],
    ["?code=abc&next=/", outage, "/auth/login?error=unavailable"],
    // Without `next` nobody knows what the link was for.
    ["?code=abc", noVerifier, "/auth/login?error=other_browser"],
  ];
  it.each(cases)("%s with a given exchange result", async (qs, result, path) => {
    mockExchange.mockResolvedValue(result);
    expect((await get(qs)).headers.get("location")).toBe(`https://pokefin.ca${path}`);
  });

  it.each([
    ["?next=/portfolio", "/portfolio"],
    ["?type=recovery", "/"],
    [`?error=access_denied&error_code=otp_expired&${RESET}`, "/auth/reset-password?error=auth_link"],
    ["?error=access_denied&error_code=otp_expired", "/auth/login?error=auth_link"],
    [`?error=access_denied&error_code=user_banned&${RESET}`, "/auth/reset-password?error=suspended"],
  ])("%s without a code never exchanges", async (qs, path) => {
    expect((await get(qs)).headers.get("location")).toBe(`https://pokefin.ca${path}`);
    expect(mockExchange).not.toHaveBeenCalled();
  });
});

it("remembers for whom a reset link was opened, and only then", async () => {
  mockExchange.mockResolvedValue({ ...ok("recovery"), data: { user: { id: "u1" }, redirectType: "recovery" } });
  const cookie = (await get("?code=abc")).cookies.get("pf-recovery");
  expect(cookie).toMatchObject({ value: "u1", httpOnly: true, sameSite: "lax" });
  mockExchange.mockResolvedValue(ok());
  expect((await get("?code=abc&next=/")).cookies.get("pf-recovery")).toBeUndefined();
});

it("passes sb_flow_id through to the exchange", async () => {
  mockExchange.mockResolvedValue(ok());
  await get("?code=abc&sb_flow_id=f1");
  expect(mockExchange).toHaveBeenLastCalledWith("abc", { flowId: "f1" });
  await get("?code=abc");
  expect(mockExchange).toHaveBeenLastCalledWith("abc", undefined);
});

it("tells the landing page that an address was confirmed, but not after a reset link", async () => {
  mockExchange.mockResolvedValue({ ...ok(), data: { user: { id: "u1" }, redirectType: null } });
  expect((await get("?code=abc&next=/")).cookies.get("pf-confirmed")).toMatchObject({
    value: "u1",
    httpOnly: true,
    path: "/api/auth/me",
  });
  mockExchange.mockResolvedValue(ok("recovery"));
  expect((await get("?code=abc")).cookies.get("pf-confirmed")).toBeUndefined();
});

it("asks for a password when more than one confirmation email was sent", async () => {
  mockUpdateUser.mockResolvedValue({ data: {}, error: null });
  const user = {
    id: "u1",
    created_at: "2026-12-18T12:00:00Z",
    confirmation_sent_at: "2026-12-27T12:00:00Z",
    email_confirmed_at: "2026-12-27T12:05:00Z",
    last_sign_in_at: "2026-12-27T12:05:01Z",
  };
  mockExchange.mockResolvedValue({ ...ok(), data: { user, redirectType: null } });
  const res = await get("?code=abc&next=/");
  expect(res.headers.get("location")).toBe("https://pokefin.ca/auth/reset-password");
  expect(mockUpdateUser).toHaveBeenCalledWith({ password: expect.stringMatching(/^.{40,72}$/) });
  expect(res.cookies.get("pf-recovery")?.value).toBe("u1");
  expect(res.cookies.get("pf-choose-password")?.value).toBe("u1");
  expect(res.cookies.get("pf-confirmed")).toBeUndefined();
});
