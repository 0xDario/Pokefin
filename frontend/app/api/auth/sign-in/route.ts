import { NextRequest, NextResponse } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { authMessage, mapAuthError } from "../../../lib/authErrors";
import { CHOOSE_PASSWORD_COOKIE, RECOVERY_COOKIE } from "../../../lib/authCookies";
import { hardenCookieOptions } from "../../../lib/cookieOptions";

/**
 * Server-side sign-in. Replaces the previous browser-side
 * `supabase.auth.signInWithPassword(...)` so the session cookie is
 * minted by the server with HttpOnly + Secure from the start. The
 * browser never writes the cookie via `document.cookie`, closing the
 * XSS-readable window that the @supabase/ssr browser client opened
 * (audit finding session-cookie F-2).
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 4096);
  if (tooLarge) return tooLarge;

  let body: { email?: unknown; password?: unknown; captchaToken?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  // A JSON body of `null` parses fine; without this guard `body.email`
  // throws and the route answers a bare 500.
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const captchaToken =
    typeof body.captchaToken === "string" ? body.captchaToken : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 }
    );
  }

  // Fail closed. Supabase verifies the token (Auth > Attack Protection),
  // but a request without one must never reach it, so the gate does not
  // depend on a dashboard toggle. Do NOT call Turnstile siteverify here:
  // tokens are single use and Supabase's own check would then fail.
  if (!captchaToken) {
    const m = authMessage("captchaRequired", 400);
    return NextResponse.json(m.body, { status: m.status });
  }

  const supabase = await createRouteSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken },
  });

  if (error) {
    logSupabaseError("sign_in_failed", error);
    const mapped = mapAuthError(error, "sign_in");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }

  const res = NextResponse.json({ user: data.user });
  // This session began with a password, so an earlier email link no longer
  // opens the "set new password" form, or asks for it.
  for (const name of [RECOVERY_COOKIE, CHOOSE_PASSWORD_COOKIE]) {
    if (req.cookies.has(name)) res.cookies.set(name, "", { ...hardenCookieOptions(), maxAge: 0 });
  }
  return res;
}
