import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import {
  CHOOSE_PASSWORD_COOKIE,
  CONFIRMED_COOKIE,
  CONFIRMED_COOKIE_PATH,
  expireSessionCookies,
  isSessionCookie,
} from "../../../lib/authCookies";
import { PROFILE_READ_LIMIT_MS } from "../../../lib/authLimits";
import { isAccountGone, isAuthoritativeSignedOut } from "../../../lib/authSession";
import { hardenCookieOptions } from "../../../lib/cookieOptions";
import { logCaughtError, logSupabaseError } from "../../../lib/logger";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Returns the caller's user and profile from the HttpOnly session cookie.
 * The browser Supabase client cannot read those cookies (it always runs as
 * anon, and RLS rejects anon on profiles), so AuthContext calls this route at
 * boot and on window focus, and the profile read happens here with the
 * cookie-backed server client (review F001).
 *
 * Contract relied on by AuthContext:
 *   200 { user: null, profile: null, hadSession }  authoritative: not signed in.
 *                                            hadSession: a session cookie was still there,
 *                                            so the visitor did not sign out in this browser
 *   200 { ..., accountGone: true }           same, because the account was deleted
 *   200 { user, profile }                    signed in (profile may be null if no row)
 *   200 { user, profile: null, profileError: true }  signed in, profile read failed
 *   200 { user, ..., emailConfirmed: true }  same, once, after the link in the confirmation email
 *   200 { user, ..., mustChoosePassword: true }  same, until the owner of a new account has chosen its password
 *   503 { error }                            could not determine the session
 * No CSRF guard: read-only, reflects only the caller's own session, and
 * never returns tokens.
 */
export async function GET() {
  const cookieStore = await cookies();
  const hadSession = cookieStore.getAll().some(({ name }) => isSessionCookie(name));
  const supabase = await createRouteSupabaseClient();

  let user: User | null = null;
  let userError: unknown = null;
  try {
    const result = await supabase.auth.getUser();
    user = result.data.user;
    userError = result.error;
  } catch (err) {
    logCaughtError("auth_me_get_user_threw", err);
    return NextResponse.json(
      { error: "Session check unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }

  if (!user) {
    if (isAccountGone(userError)) {
      // Or every later visit would be told again.
      expireSessionCookies(cookieStore);
      return NextResponse.json({ user: null, profile: null, accountGone: true }, { headers: NO_STORE });
    }
    if (isAuthoritativeSignedOut(userError)) {
      // Or every later check would ask the auth service about it again.
      if (hadSession) expireSessionCookies(cookieStore);
      return NextResponse.json({ user: null, profile: null, hadSession }, { headers: NO_STORE });
    }
    logSupabaseError("auth_me_unavailable", userError as { message?: unknown; code?: unknown; name?: unknown });
    return NextResponse.json(
      { error: "Session check unavailable" },
      { status: 503, headers: NO_STORE }
    );
  }

  const justConfirmed = cookieStore.get(CONFIRMED_COOKIE)?.value === user.id;
  if (justConfirmed) {
    cookieStore.set(CONFIRMED_COOKIE, "", {
      ...hardenCookieOptions({ path: CONFIRMED_COOKIE_PATH }),
      maxAge: 0,
    });
  }
  const news = {
    ...(justConfirmed && { emailConfirmed: true }),
    ...(cookieStore.get(CHOOSE_PASSWORD_COOKIE)?.value === user.id && { mustChoosePassword: true }),
  };

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, username, email")
    .eq("id", user.id)
    .abortSignal(AbortSignal.timeout(PROFILE_READ_LIMIT_MS))
    .maybeSingle();

  if (profileError) {
    logSupabaseError("profile_fetch_failed", profileError);
    return NextResponse.json(
      { user, profile: null, profileError: true, ...news },
      { headers: NO_STORE }
    );
  }

  return NextResponse.json({ user, profile: profile ?? null, ...news }, { headers: NO_STORE });
}
