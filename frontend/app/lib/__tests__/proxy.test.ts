/** @jest-environment node */
/**
 * proxy.ts: route protection and session-cookie propagation (review F050).
 * Rate limiting is covered by proxy.rateLimit.test.ts (WP02).
 */
import { NextRequest } from "next/server";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { _resetRateLimitStoreForTests } from "../rateLimit";

type CookieToSet = { name: string; value: string; options?: Record<string, unknown> };

let mockUser: { id: string } | null = null;
let mockRotated: CookieToSet[] = [];
let mockError: unknown = null;
jest.mock("server-only", () => ({}));

jest.mock("@supabase/ssr", () => ({
  ...jest.requireActual("@supabase/ssr"),
  createServerClient: (
    _url: string,
    _key: string,
    options: { cookies: { setAll: (cookies: CookieToSet[]) => void } }
  ) => ({
    auth: {
      getUser: async () => {
        // Simulates @supabase/ssr rotating the refresh token mid-request.
        if (mockRotated.length > 0) options.cookies.setAll(mockRotated);
        return { data: { user: mockUser }, error: mockError };
      },
    },
  }),
}));

import { proxy } from "../../../proxy";

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_KEY"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function req(path: string) {
  return new NextRequest(`https://pokefin.ca${path}`, {
    headers: { "x-forwarded-for": "203.0.113.50" },
  });
}
const passedThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";

beforeEach(() => {
  _resetRateLimitStoreForTests();
  mockUser = null;
  mockRotated = [];
  mockError = null;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://stub.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_KEY = "stub-key";
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("route protection", () => {
  it("redirects an anonymous /portfolio request to login with next=", async () => {
    const res = await proxy(req("/portfolio"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://pokefin.ca/auth/login?next=%2Fportfolio");
  });

  it("keeps nested account paths in next=", async () => {
    const res = await proxy(req("/account/settings"));
    expect(res.headers.get("location")).toBe(
      "https://pokefin.ca/auth/login?next=%2Faccount%2Fsettings"
    );
  });

  it("lets a signed-in user through", async () => {
    mockUser = { id: "u1" };
    const res = await proxy(req("/portfolio"));
    expect(passedThrough(res)).toBe(true);
  });

  it("keeps the query of the page in next=, and out of the login address", async () => {
    const res = await proxy(req("/portfolio?add=42"));
    expect(res.headers.get("location")).toBe("https://pokefin.ca/auth/login?next=%2Fportfolio%3Fadd%3D42");
  });

  it.each([
    ["a 503", new AuthRetryableFetchError("x", 503)],
    ["a dropped connection", new AuthRetryableFetchError("x", 0)],
    ["a 429", new AuthApiError("x", 429, "over_request_rate_limit")],
    ["a project over its quota", new AuthApiError("exceed_egress_quota", 402, undefined)],
    ["a gateway's 401", new AuthApiError("Invalid API key", 401, undefined)],
  ])("does not send anyone to the login form because of %s", async (_name, error) => {
    mockError = error;
    expect(passedThrough(await proxy(req("/portfolio")))).toBe(true);
    expect(passedThrough(await proxy(req("/account")))).toBe(true);
  });

  it("redirects when the auth service rejects the session", async () => {
    mockError = new AuthApiError("x", 403, "bad_jwt");
    expect((await proxy(req("/portfolio"))).status).toBe(307);
  });

  it("says that the session has ended to whoever still had one", async () => {
    mockError = new AuthApiError("x", 403, "session_not_found");
    // The check itself removes the cookie.
    mockRotated = [{ name: "sb-stub-auth-token.0", value: "" }];
    const withCookie = (name: string) => {
      const request = req("/account");
      request.cookies.set(name, "x");
      return proxy(request).then((res) => res.headers.get("location"));
    };
    expect(await withCookie("sb-stub-auth-token.0")).toBe(
      "https://pokefin.ca/auth/login?next=%2Faccount&notice=session_ended"
    );
    expect(await withCookie("sb-stub-auth-token-code-verifier")).toBe(
      "https://pokefin.ca/auth/login?next=%2Faccount"
    );
  });

  it("does not protect unrelated paths", async () => {
    expect(passedThrough(await proxy(req("/api/products")))).toBe(true);
    expect(passedThrough(await proxy(req("/portfolio-tips")))).toBe(true);
  });

  it("fails closed (503) on protected paths when Supabase env is missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect((await proxy(req("/account"))).status).toBe(503);
    expect(passedThrough(await proxy(req("/api/products")))).toBe(true);
  });
});

describe("session cookies (audit session-cookie F-1, F-5)", () => {
  const rotated: CookieToSet = {
    name: "sb-stub-auth-token",
    value: "rotated",
    options: { httpOnly: false, maxAge: 100, path: "/" },
  };

  it("copies a rotation that happened during getUser onto the login redirect, hardened", async () => {
    mockRotated = [rotated];
    const res = await proxy(req("/portfolio"));
    expect(res.status).toBe(307);
    const cookie = res.cookies.get("sb-stub-auth-token");
    expect(cookie).toMatchObject({ value: "rotated", httpOnly: true, sameSite: "lax", path: "/" });
    expect(res.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("keeps the rotation on a pass-through response too", async () => {
    mockUser = { id: "u1" };
    mockRotated = [rotated];
    const res = await proxy(req("/portfolio"));
    expect(passedThrough(res)).toBe(true);
    expect(res.cookies.get("sb-stub-auth-token")).toMatchObject({ value: "rotated", httpOnly: true });
  });

  it("hands the renewed session to the page, so that it is not renewed twice", async () => {
    mockUser = { id: "u1" };
    mockRotated = [rotated];
    const res = await proxy(req("/portfolio"));
    expect(res.headers.get("x-middleware-request-cookie")).toContain("sb-stub-auth-token=rotated");
  });
});
