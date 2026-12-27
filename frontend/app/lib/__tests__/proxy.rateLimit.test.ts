/** @jest-environment node */
import { NextRequest } from "next/server";
import { AUTH_MESSAGES } from "../authErrors";
import { RATE_LIMITS, _resetRateLimitStoreForTests } from "../rateLimit";

jest.mock("server-only", () => ({}));
const mockGetUser = jest.fn(async () => ({ data: { user: null }, error: null }));
jest.mock("@supabase/ssr", () => ({
  ...jest.requireActual("@supabase/ssr"),
  createServerClient: () => ({ auth: { getUser: () => mockGetUser() } }),
}));

import { proxy } from "../../../proxy";

function req(path: string, method = "GET", ip = "203.0.113.7") {
  return new NextRequest(`https://pokefin.ca${path}`, {
    method,
    headers: { "x-forwarded-for": ip },
  });
}

beforeEach(() => _resetRateLimitStoreForTests());

it("never rate-limits auth page loads", async () => {
  for (let i = 0; i < 30; i++) {
    for (const p of ["/auth/login", "/auth/signup", "/auth/forgot-password", "/auth/reset-password"]) {
      expect((await proxy(req(p))).status).not.toBe(429);
    }
  }
});

it("allows RATE_LIMITS.sensitive.limit sign-in POSTs per minute, then 429", async () => {
  for (let i = 0; i < RATE_LIMITS.sensitive.limit; i++) {
    expect((await proxy(req("/api/auth/sign-in", "POST"))).status).not.toBe(429);
  }
  const denied = await proxy(req("/api/auth/sign-in", "POST"));
  expect(denied.status).toBe(429);
  expect(denied.headers.get("retry-after")).toBeTruthy();
  // The forms show this text.
  expect(await denied.json()).toEqual({ error: AUTH_MESSAGES.rateLimited, code: "rateLimited" });
});

it("gives each credential endpoint its own budget", async () => {
  for (let i = 0; i <= RATE_LIMITS.sensitive.limit; i++) await proxy(req("/api/auth/sign-in", "POST"));
  expect((await proxy(req("/api/auth/sign-in", "POST"))).status).toBe(429);
  expect((await proxy(req("/api/auth/sign-up", "POST"))).status).not.toBe(429);
  expect((await proxy(req("/api/auth/forgot-password", "POST"))).status).not.toBe(429);
});

it("limits per IP", async () => {
  for (let i = 0; i <= RATE_LIMITS.sensitive.limit; i++) await proxy(req("/api/auth/sign-in", "POST"));
  expect((await proxy(req("/api/auth/sign-in", "POST"))).status).toBe(429);
  expect((await proxy(req("/api/auth/sign-in", "POST", "198.51.100.9"))).status).not.toBe(429);
});

it("does not limit a normal number of email callbacks", async () => {
  for (let i = 0; i < 15; i++) {
    expect((await proxy(req("/auth/callback?code=abc"))).status).not.toBe(429);
  }
});

it("never refuses a sign-out, however busy the address was", async () => {
  for (let i = 0; i <= RATE_LIMITS.general.limit; i++) await proxy(req("/api/portfolio"));
  expect((await proxy(req("/api/portfolio"))).status).toBe(429);
  expect((await proxy(req("/api/auth/sign-out", "POST"))).status).not.toBe(429);
});

// The auth service counts renewals and sign-ins of all visitors together.
describe("requests that renew an expired session", () => {
  const COOKIE = "sb-stub-auth-token";
  const withSession = (path: string, expiresInSeconds: number, { ip = "203.0.113.7", method = "GET" } = {}) => {
    const request = req(path, method, ip);
    const session = { access_token: "a", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds };
    request.cookies.set(COOKIE, `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
    return proxy(request);
  };
  const useUp = async (path: string) => {
    for (let i = 0; i < RATE_LIMITS.renewal.limit; i++) {
      expect((await withSession(path, -10)).status).not.toBe(429);
    }
  };
  const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const savedKey = process.env.NEXT_PUBLIC_SUPABASE_KEY;
  beforeEach(() => {
    mockGetUser.mockClear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://stub.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_KEY = "stub-key";
  });
  afterAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl;
    process.env.NEXT_PUBLIC_SUPABASE_KEY = savedKey;
  });

  it("have a limit of their own, for the protected pages and /api/* together", async () => {
    await useUp("/portfolio");
    expect(mockGetUser).toHaveBeenCalledTimes(RATE_LIMITS.renewal.limit);
    const refused = await withSession("/api/auth/me", -10);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    // Nobody else is held up: not with a session that lasts, not without one, not elsewhere.
    expect((await withSession("/api/auth/me", 3600)).status).toBe(200);
    expect((await proxy(req("/api/auth/me"))).status).toBe(200);
    expect((await withSession("/api/auth/me", -10, { ip: "198.51.100.9" })).status).toBe(200);
  });

  it("share it with the codes of email links, which cost the auth service the same", async () => {
    const code = "/auth/callback?code=5b1a3e34-62f5-4f1e-9c0d-0f3b6a1f7e11";
    for (let i = 0; i < RATE_LIMITS.renewal.limit; i++) expect((await proxy(req(code))).status).toBe(200);
    expect((await proxy(req(code))).status).toBe(429);
    expect((await withSession("/api/auth/me", -10)).status).toBe(429);
    // A link that has failed already carries no code.
    expect((await proxy(req("/auth/callback?error=access_denied"))).status).toBe(200);
    expect((await proxy(req(code, "GET", "198.51.100.9"))).status).toBe(200);
  });

  it("never cost anybody the page, which then asks for itself", async () => {
    await useUp("/api/auth/me");
    const res = await withSession("/portfolio", -10);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("never cost anybody the sign-out, which then does without the auth service", async () => {
    await useUp("/api/auth/me");
    const res = await withSession("/api/auth/sign-out", -10, { method: "POST" });
    expect(res.headers.get("x-middleware-next")).toBe("1");
    // The route still sees which cookies to remove, but no session to renew.
    expect(res.headers.get("x-middleware-request-cookie")).toBe(`${COOKIE}=-`);
  });
});

it("lets one address check only a few email tokens, which the auth service counts for everybody together", async () => {
  for (let i = 0; i < RATE_LIMITS.emailToken.limit; i++) {
    expect((await proxy(req("/auth/confirm", "POST"))).status).toBe(200);
  }
  expect((await proxy(req("/auth/confirm", "POST"))).status).toBe(429);
  // Opening the link only shows the button.
  expect((await proxy(req("/auth/confirm"))).status).toBe(200);
  expect((await proxy(req("/auth/confirm", "POST", "198.51.100.9"))).status).toBe(200);
});

it("counts the email links apart from everything else", async () => {
  for (let i = 0; i < RATE_LIMITS.emailLink.limit; i++) await proxy(req("/auth/confirm"));
  expect((await proxy(req("/auth/confirm"))).status).toBe(429);
  expect((await proxy(req("/api/portfolio"))).status).not.toBe(429);
});
