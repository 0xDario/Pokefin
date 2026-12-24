/** @jest-environment node */
import { NextRequest } from "next/server";
import { AUTH_MESSAGES } from "../authErrors";
import { RATE_LIMITS, _resetRateLimitStoreForTests } from "../rateLimit";

jest.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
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
