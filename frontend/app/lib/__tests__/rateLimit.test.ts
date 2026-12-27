import {
  RATE_LIMITS,
  _resetRateLimitStoreForTests,
  classifyRoute,
  clientIp,
  rateLimit,
  rateLimitKey,
} from "../rateLimit";

describe("rateLimit", () => {
  beforeEach(() => _resetRateLimitStoreForTests());

  it("allows requests up to the limit, then rejects", () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      const r = rateLimit("k", 5, 60_000, now);
      expect(r.success).toBe(true);
    }
    const denied = rateLimit("k", 5, 60_000, now);
    expect(denied.success).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.resetSeconds).toBe(60);
  });

  it("opens a new window after windowMs elapses", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) rateLimit("k", 5, 60_000, t0);
    expect(rateLimit("k", 5, 60_000, t0).success).toBe(false);

    const t1 = t0 + 60_001;
    expect(rateLimit("k", 5, 60_000, t1).success).toBe(true);
  });

  it("scopes by key", () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) rateLimit("a", 5, 60_000, now);
    expect(rateLimit("a", 5, 60_000, now).success).toBe(false);
    expect(rateLimit("b", 5, 60_000, now).success).toBe(true);
  });

  it("returns shrinking remaining count", () => {
    const now = 1_000_000;
    expect(rateLimit("k", 3, 60_000, now).remaining).toBe(2);
    expect(rateLimit("k", 3, 60_000, now).remaining).toBe(1);
    expect(rateLimit("k", 3, 60_000, now).remaining).toBe(0);
  });
});

describe("classifyRoute", () => {
  it("classifies the credential endpoints as sensitive", () => {
    for (const p of [
      "/api/auth/sign-in",
      "/api/auth/sign-up",
      "/api/auth/update-password",
      "/api/auth/forgot-password",
      "/api/auth/resend-confirmation",
    ]) {
      expect(classifyRoute(p)).toBe("sensitive");
    }
  });
  it("ignores a trailing slash", () => {
    expect(classifyRoute("/api/auth/sign-in/")).toBe("sensitive");
  });
  it("classifies /api/account/* as sensitive", () => {
    expect(classifyRoute("/api/account/delete")).toBe("sensitive");
    expect(classifyRoute("/api/account/export")).toBe("sensitive");
  });
  it("keeps /api/auth/me general", () => {
    expect(classifyRoute("/api/auth/me")).toBe("general");
  });
  it("never refuses a sign-out", () => {
    expect(classifyRoute("/api/auth/sign-out")).toBeNull();
  });
  it("gives the email links a budget of their own", () => {
    expect(classifyRoute("/auth/callback")).toBe("emailLink");
    expect(classifyRoute("/auth/confirm")).toBe("emailLink");
  });
  it("does not limit the static auth pages", () => {
    for (const p of ["/auth/login", "/auth/signup", "/auth/forgot-password", "/auth/reset-password"]) {
      expect(classifyRoute(p)).toBeNull();
    }
  });
  it("classifies other /api/* as general", () => {
    expect(classifyRoute("/api/products")).toBe("general");
  });
  it("does not classify non-api/auth paths", () => {
    expect(classifyRoute("/")).toBeNull();
    expect(classifyRoute("/portfolio")).toBeNull();
  });
});

describe("rateLimitKey", () => {
  it("keys sensitive buckets per path and IP", () => {
    expect(rateLimitKey("sensitive", "/api/auth/sign-in", "1.2.3.4")).toBe("sensitive:/api/auth/sign-in:1.2.3.4");
    expect(rateLimitKey("sensitive", "/api/auth/sign-in/", "1.2.3.4")).toBe("sensitive:/api/auth/sign-in:1.2.3.4");
  });
  it("keys general buckets per IP only", () => {
    expect(rateLimitKey("general", "/api/products", "1.2.3.4")).toBe("general:1.2.3.4");
  });
});

describe("clientIp", () => {
  it("picks the first hop from x-forwarded-for", () => {
    const headers = new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" });
    expect(clientIp({ headers })).toBe("1.2.3.4");
  });

  it("falls back to x-real-ip", () => {
    const headers = new Headers({ "x-real-ip": "5.6.7.8" });
    expect(clientIp({ headers })).toBe("5.6.7.8");
  });

  it("returns 'anon' if no header is present", () => {
    expect(clientIp({ headers: new Headers() })).toBe("anon");
  });
});

describe("RATE_LIMITS sanity", () => {
  it("sensitive is tighter than general", () => {
    expect(RATE_LIMITS.sensitive.limit).toBeLessThan(RATE_LIMITS.general.limit);
    expect(RATE_LIMITS.sensitive.limit).toBe(10);
  });
});
