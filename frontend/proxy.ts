import { NextResponse, type NextRequest } from "next/server";
import { authMessage } from "./app/lib/authErrors";
import { isSessionCookie } from "./app/lib/authCookies";
import { isAuthoritativeSignedOut, needsRenewal } from "./app/lib/authSession";
import { createRequestSupabaseClient } from "./app/lib/requestSupabase";
import { needsSession } from "./app/lib/redirects";
import type { SessionNotice } from "./app/lib/sessionNotice";
import { hasSupabaseEnv } from "./app/lib/supabaseEnv";
import {
  RATE_LIMITS,
  classifyRoute,
  clientIp,
  rateLimit,
  rateLimitKey,
  type RouteClass,
} from "./app/lib/rateLimit";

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

/** The app's own requests get JSON, so that every form can show the text. */
function tooManyRequests(path: string, resetSeconds: number) {
  const headers = { "Retry-After": String(resetSeconds), "Cache-Control": "no-store" };
  if (path.startsWith("/api/")) {
    const { status, body } = authMessage("rateLimited", 429);
    return NextResponse.json(body, { status, headers });
  }
  return new NextResponse("Too many requests. Please wait a minute, then reload this page.", {
    status: 429,
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
  });
}

/** The page itself asks again, so it is not worth making a visitor wait here. */
const SESSION_CHECK_TIMEOUT_MS = 2_500;

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;

  if (path === "/") {
    const callback = strayAuthLink(req);
    return callback ? NextResponse.redirect(callback) : NextResponse.next();
  }

  // 1) Rate limit credential endpoints, /api/* and the email links before
  //    any auth work. Static /auth/* pages are not limited (F077).
  const ip = clientIp(req);
  const count = (routeClass: RouteClass) => {
    const { limit, windowMs } = RATE_LIMITS[routeClass];
    return rateLimit(rateLimitKey(routeClass, path, ip), limit, windowMs);
  };
  const routeClass = classifyRoute(path);
  if (routeClass) {
    const result = count(routeClass);
    if (!result.success) return tooManyRequests(path, result.resetSeconds);
  }

  if (path === "/auth/confirm" && req.method === "POST") {
    const result = count("emailToken");
    if (!result.success) return tooManyRequests(path, result.resetSeconds);
  }

  // 2) An expired session costs a call to the auth service, from a budget that
  //    all visitors share, whoever wrote the cookie. So does the code of an
  //    email link, whoever made it up.
  const exchangesCode = path === "/auth/callback" && Boolean(req.nextUrl.searchParams.get("code"));
  const mayRenew = needsSession(path) || path.startsWith("/api/");
  if (exchangesCode || (mayRenew && (await needsRenewal(req.cookies.getAll())))) {
    const result = count("renewal");
    if (!result.success) {
      // The page is the same for everybody. It asks for the session itself, and
      // says what to do when that is refused as well.
      if (needsSession(path)) return NextResponse.next();
      if (path !== "/api/auth/sign-out") return tooManyRequests(path, result.resetSeconds);
      // Signing out has to work in this browser even now, as in an outage. The
      // route removes the cookies by their names.
      for (const { name } of req.cookies.getAll()) if (isSessionCookie(name)) req.cookies.set(name, "-");
      return NextResponse.next({ request: req });
    }
  }

  // 3) Only the protected pages need a session here. Route handlers check and
  //    renew it themselves (createRouteSupabaseClient); doing it here as well
  //    renewed an expired session several times for one page.
  if (!needsSession(path)) return NextResponse.next();

  // 4) Fail closed if Supabase env vars are missing: we cannot verify the
  //    session, so deny rather than allow.
  if (!hasSupabaseEnv()) return new NextResponse("Service unavailable", { status: 503 });

  // 5) Refresh the session. Rotated cookies are collected by the helper and
  //    written onto whichever response we return, so a rotation is never lost
  //    on the login redirect (audit session-cookie F-5).
  // Signing out takes the cookie away, so whoever still has one did not sign
  // out here. Read now: the check removes the cookie of an ended session.
  const hadSession = req.cookies.getAll().some(({ name }) => isSessionCookie(name));
  const { supabase, applyTo } = createRequestSupabaseClient(req, {
    checkTimeoutMs: SESSION_CHECK_TIMEOUT_MS,
  });
  // Only a real "no" leads to the login form. When the auth service cannot
  // answer, the page loads and offers to try again (SessionUnavailable).
  const signedOut = await supabase.auth.getUser().then(
    ({ data, error }) => !data.user && isAuthoritativeSignedOut(error),
    () => false
  );
  if (signedOut) {
    const url = req.nextUrl.clone();
    url.pathname = "/auth/login";
    // The page's own query belongs to the page to return to.
    url.search = "";
    url.searchParams.set("next", `${path}${req.nextUrl.search}`);
    if (hadSession) url.searchParams.set("notice", "session_ended" satisfies SessionNotice);
    return applyTo(NextResponse.redirect(url));
  }

  // After getUser(): `req` now carries the renewed session, if there is one.
  return applyTo(NextResponse.next({ request: req }));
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
