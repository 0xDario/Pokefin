import { NextRequest, NextResponse } from "next/server";
import {
  RETURN_COOKIE,
  RETURN_MAX_AGE_SECONDS,
  SIGN_UP_COOKIE,
  SIGN_UP_MAX_AGE_SECONDS,
} from "../../../lib/authCookies";
import { PROFILE_READ_LIMIT_MS } from "../../../lib/authLimits";
import { signUpNote } from "../../../lib/authPassword";
import { hardenCookieOptions } from "../../../lib/cookieOptions";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import {
  EMAIL_LIMIT_EVENT,
  authMessage,
  isEmailLimit,
  mapAuthError,
  passwordRefusal,
} from "../../../lib/authErrors";
import { safeReturnToPath } from "../../../lib/redirects";
import { authCallbackUrl } from "../../../lib/siteUrl";
import { isValidUsername } from "../../../lib/validation";

/**
 * Server-side sign-up. The profile row is created by the
 * on_auth_user_created trigger reading raw_user_meta_data. Answers the same
 * whether or not the address has an account, with one exception: when the email
 * cannot be sent, only an address with a confirmed account gets an "ok". Hiding
 * that would send every new visitor to a mailbox where nothing arrives, and
 * without an account there is nothing to send again.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  // A captcha token has up to 2 KB, and so has the address to return to.
  const tooLarge = rejectIfBodyTooLarge(req, 8192);
  if (tooLarge) return tooLarge;

  let body: {
    email?: unknown;
    password?: unknown;
    username?: unknown;
    captchaToken?: unknown;
    next?: unknown;
  } | null;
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
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const captchaToken =
    typeof body.captchaToken === "string" ? body.captchaToken : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 }
    );
  }

  // Mirrors the profiles_username_format CHECK. Without this, a malformed
  // username fails inside the on_auth_user_created trigger and GoTrue
  // answers an opaque 500 (F132).
  if (!isValidUsername(username)) {
    const m = authMessage("invalidUsername", 400);
    return NextResponse.json(m.body, { status: m.status });
  }
  const refusal = passwordRefusal(password);
  if (refusal) return NextResponse.json(refusal.body, { status: refusal.status });
  if (!captchaToken) {
    const m = authMessage("captchaRequired", 400);
    return NextResponse.json(m.body, { status: m.status });
  }

  const supabase = await createRouteSupabaseClient();
  // First, and whatever the address is: the auth service itself never looks at
  // the name when the address has an account. Without an answer (or before
  // migration 0057) the sign-up goes ahead.
  const { data: nameIsFree, error: nameError } = await supabase
    .rpc("is_username_free", { p_username: username })
    .abortSignal(AbortSignal.timeout(PROFILE_READ_LIMIT_MS));
  if (nameError) logSupabaseError("username_check_failed", nameError);
  if (nameIsFree === false) {
    const m = authMessage("usernameTaken", 409);
    return NextResponse.json(m.body, { status: m.status });
  }

  const signedUpAt = Date.now();
  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      captchaToken,
      // Send the confirmation link through the server callback, which
      // reads the HttpOnly PKCE verifier this client just stored. Without
      // it the link falls back to the bare Site URL. The callback knows by
      // `next` that the link is one of ours, and for confirming an address.
      emailRedirectTo: authCallbackUrl("/"),
      data: { username },
    },
  });

  if (error && isEmailLimit(error)) {
    logSupabaseError(EMAIL_LIMIT_EVENT, error);
  } else if (error) {
    logSupabaseError("sign_up_failed", error);
    const mapped = mapAuthError(error, nameIsFree ? "sign_up" : "sign_up_unchecked");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }

  // Never the returned user: for an address that already has an account it is a
  // made-up one that can be told from a real one.
  const res = NextResponse.json({ ok: true });
  // Also without a target: one from an earlier attempt must not come back.
  const returnTo = safeReturnToPath(typeof body.next === "string" ? body.next : null);
  res.cookies.set(RETURN_COOKIE, returnTo === "/" ? "" : returnTo, {
    ...hardenCookieOptions({ path: "/auth" }),
    maxAge: returnTo === "/" ? 0 : RETURN_MAX_AGE_SECONDS,
  });
  res.cookies.set(SIGN_UP_COOKIE, signUpNote(email, signedUpAt), {
    ...hardenCookieOptions({ path: "/auth" }),
    maxAge: SIGN_UP_MAX_AGE_SECONDS,
  });
  return res;
}
