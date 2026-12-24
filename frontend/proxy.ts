import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { hardenCookieOptions } from "./app/lib/cookieOptions";
import {
  RATE_LIMITS,
  classifyRoute,
  clientIp,
  rateLimit,
  rateLimitKey,
} from "./app/lib/rateLimit";

const PROTECTED_PATTERNS: RegExp[] = [
  /^\/account(?:\/|$)/,
  /^\/portfolio(?:\/|$)/,
];

// Supabase sends an email link to the bare Site URL, not to /auth/callback,
// whenever its redirect allow list does not accept the callback address.
// Without this the visitor would land on the home page, still signed out, with
// an unused code in the address bar. The code is always a UUID.
const AUTH_CODE_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function strayAuthLink(req: NextRequest): URL | null {
  if (req.nextUrl.pathname !== "/") return null;
  const params = req.nextUrl.searchParams;
  if (!AUTH_CODE_RE.test(params.get("code") ?? "") && !params.has("error_code")) return null;
  const url = req.nextUrl.clone();
  url.pathname = "/auth/callback";
  return url;
}

function tooManyRequests(resetSeconds: number) {
  return new NextResponse("Too Many Requests", {
    status: 429,
    headers: {
      "Retry-After": String(resetSeconds),
      "Content-Type": "text/plain",
    },
  });
}

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;

  if (path === "/") {
    const callback = strayAuthLink(req);
    return callback ? NextResponse.redirect(callback) : NextResponse.next();
  }

  // 1) Rate limit credential endpoints, /api/* and /auth/callback before
  //    any auth work. Static /auth/* pages are not limited (F077).
  const routeClass = classifyRoute(path);
  if (routeClass) {
    const { limit, windowMs } = RATE_LIMITS[routeClass];
    const ip = clientIp(req);
    const result = rateLimit(rateLimitKey(routeClass, path, ip), limit, windowMs);
    if (!result.success) return tooManyRequests(result.resetSeconds);
  }

  const res = NextResponse.next({ request: req });

  // 2) Fail closed if Supabase env vars are missing — for protected
  //    routes we cannot verify the session, so deny rather than allow.
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_KEY;
  if (!supabaseUrl || !supabaseKey) {
    const requiresAuth = PROTECTED_PATTERNS.some((re) => re.test(path));
    if (requiresAuth) {
      return new NextResponse("Service unavailable", { status: 503 });
    }
    return res;
  }

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return req.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          res.cookies.set({
            name,
            value,
            ...hardenCookieOptions(options),
          });
        });
      },
    },
  });

  // 3) Refresh the session and surface rotated cookies onto this response.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const requiresAuth = PROTECTED_PATTERNS.some((re) => re.test(path));

  if (requiresAuth && !user) {
    const url = req.nextUrl.clone();
    url.pathname = "/auth/login";
    url.searchParams.set("next", path);
    const redirectRes = NextResponse.redirect(url);
    // Carry over any cookies setAll wrote onto `res` (e.g. a refresh-
    // token rotation that landed mid-request). Without this, the
    // rotation is lost and the next request still presents the old
    // refresh token. Audit finding session-cookie F-5.
    res.cookies.getAll().forEach((cookie) => {
      redirectRes.cookies.set(cookie);
    });
    return redirectRes;
  }

  return res;
}

export const config = {
  matcher: [
    "/account/:path*",
    "/portfolio/:path*",
    "/api/:path*",
    "/auth/:path*",
    // Only with these parameters, so the home page itself stays cached.
    { source: "/", has: [{ type: "query", key: "code" }] },
    { source: "/", has: [{ type: "query", key: "error_code" }] },
  ],
};
