/** @jest-environment node */
import { NextRequest } from "next/server";

const mockExchange = jest.fn();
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
  const failed = {
    data: { user: null, session: null, redirectType: null },
    error: { name: "AuthPKCECodeVerifierMissingError", status: 400 },
  };
  const cases: Array<[string, unknown, string]> = [
    ["?code=abc", ok("recovery"), "/auth/reset-password"],
    ["?code=abc&next=/portfolio", ok(), "/portfolio"],
    ["?code=abc&next=//evil.example", ok(), "/"],
    ["?code=abc&next=/auth/reset-password", failed, "/auth/reset-password"],
    ["?code=abc", failed, "/auth/login?error=auth_link"],
  ];
  it.each(cases)("%s with a given exchange result", async (qs, result, path) => {
    mockExchange.mockResolvedValue(result);
    expect((await get(qs)).headers.get("location")).toBe(`https://pokefin.ca${path}`);
  });

  it.each([
    ["?next=/portfolio", "/portfolio"],
    ["?type=recovery", "/"],
    ["?error=access_denied&error_code=otp_expired&next=/auth/reset-password", "/auth/reset-password"],
    ["?error=access_denied&error_code=otp_expired", "/auth/login?error=auth_link"],
  ])("%s without a code never exchanges", async (qs, path) => {
    expect((await get(qs)).headers.get("location")).toBe(`https://pokefin.ca${path}`);
    expect(mockExchange).not.toHaveBeenCalled();
  });
});

it("passes sb_flow_id through to the exchange", async () => {
  mockExchange.mockResolvedValue(ok());
  await get("?code=abc&sb_flow_id=f1");
  expect(mockExchange).toHaveBeenLastCalledWith("abc", { flowId: "f1" });
  await get("?code=abc");
  expect(mockExchange).toHaveBeenLastCalledWith("abc", undefined);
});
