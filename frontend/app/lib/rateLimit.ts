/**
 * In-memory token-bucket rate limiter for Next.js middleware.
 *
 * Limitation: state lives in the module scope of a single serverless
 * instance. A cold-start scale-out gets its own counters, so this
 * provides burst-protection per-instance — not the durable shared
 * limit you get with Upstash/Redis. Acceptable as a stopgap; see
 * HARDENING_FOLLOWUPS.md section 4 for the upgrade path.
 *
 * Algorithm: fixed-window. Each key tracks (windowStart, count). A
 * request consumes 1 token if count < limit; otherwise rejected with
 * the seconds-until-reset for Retry-After.
 */

type Bucket = { windowStart: number; count: number };

const store = new Map<string, Bucket>();
const MAX_KEYS = 10_000;

export interface RateLimitResult {
  success: boolean;
  remaining: number;
  resetSeconds: number;
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): RateLimitResult {
  // Evict opportunistically when the map gets large, to avoid an
  // unbounded memory footprint on a long-lived instance.
  if (store.size > MAX_KEYS) {
    for (const [k, b] of store) {
      if (now - b.windowStart > windowMs) store.delete(k);
      if (store.size <= MAX_KEYS / 2) break;
    }
  }

  const bucket = store.get(key);
  if (!bucket || now - bucket.windowStart >= windowMs) {
    store.set(key, { windowStart: now, count: 1 });
    return {
      success: true,
      remaining: limit - 1,
      resetSeconds: Math.ceil(windowMs / 1000),
    };
  }

  if (bucket.count >= limit) {
    const resetSeconds = Math.ceil(
      (bucket.windowStart + windowMs - now) / 1000
    );
    return { success: false, remaining: 0, resetSeconds };
  }

  bucket.count += 1;
  return {
    success: true,
    remaining: limit - bucket.count,
    resetSeconds: Math.ceil((bucket.windowStart + windowMs - now) / 1000),
  };
}

export const RATE_LIMITS = {
  // Per-IP limit shared by every other /api/* request. It protects one server
  // process against a flood, and a family or a shop shares one address.
  general: { limit: 180, windowMs: 60_000 },
  // Opening an email link. What asks the auth service has a smaller limit below.
  emailLink: { limit: 60, windowMs: 60_000 },
  // Requests that make our server renew an expired session, or exchange the code
  // of an email link for one. The auth service counts those for all visitors
  // together, along with sign-ins: 30 at once, then 30 a minute (its default).
  // One address must not use that up. A window of restored tabs needs few: the
  // first answers bring the others the new session.
  renewal: { limit: 20, windowMs: 60_000 },
  // The button behind an email link. The auth service counts the tokens that it
  // checks for all visitors together: 30 at once, then 6 a minute (its default).
  emailToken: { limit: 5, windowMs: 60_000 },
  // Credential and account endpoints. proxy.ts keys this class per path,
  // so each endpoint has its own budget per IP. 10 (not 5) so a Turnstile
  // solve plus two typos and a retry does not lock a real user out.
  sensitive: { limit: 10, windowMs: 60_000 },
} as const;

export type RouteClass = keyof typeof RATE_LIMITS;

// Exact paths, not a prefix: /api/auth/me is called on every page load
// and window focus (AuthContext.tsx) and must stay "general".
const SENSITIVE_PATHS = new Set([
  "/api/auth/sign-in",
  "/api/auth/sign-up",
  "/api/auth/update-password",
  "/api/auth/forgot-password",
  "/api/auth/resend-confirmation",
]);

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

export function classifyRoute(pathname: string): RouteClass | null {
  const path = normalizePath(pathname);
  if (SENSITIVE_PATHS.has(path)) return "sensitive";
  if (path.startsWith("/api/account/")) return "sensitive";
  // Signing out must work even after a busy minute: a refused sign-out leaves
  // the account open on a shared computer.
  if (path === "/api/auth/sign-out") return null;
  if (path === "/auth/callback" || path === "/auth/confirm") return "emailLink";
  if (path.startsWith("/api/")) return "general";
  // /auth/login, /auth/signup, /auth/forgot-password, /auth/reset-password
  // are static pages. Limiting their HTML GETs and RSC prefetches only
  // locks visitors out of login (review finding F077).
  return null;
}

/**
 * Bucket key. Sensitive buckets are per path so a burst on one endpoint
 * (for example sign-up) cannot starve another (sign-in). The others
 * stay per IP, so that a budget is not multiplied by the number of routes.
 */
export function rateLimitKey(routeClass: RouteClass, pathname: string, ip: string): string {
  return routeClass === "sensitive"
    ? `sensitive:${normalizePath(pathname)}:${ip}`
    : `${routeClass}:${ip}`;
}

export function clientIp(req: { headers: Headers }): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "anon";
}

// Test-only escape hatch so unit tests can isolate state.
export function _resetRateLimitStoreForTests() {
  store.clear();
}
