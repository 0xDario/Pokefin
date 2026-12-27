import { NextRequest, NextResponse } from "next/server";
import { createClient, type User } from "@supabase/supabase-js";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import {
  authMessage,
  mapAuthError,
  passwordRefusal,
  type MappedAuthError,
} from "../../../lib/authErrors";
import {
  CHOOSE_PASSWORD_COOKIE,
  RECOVERY_COOKIE,
  RECOVERY_MAX_AGE_SECONDS,
} from "../../../lib/authCookies";
import { createAuthFetch } from "../../../lib/authFetch";
import { startedWithEmailLink } from "../../../lib/authSession";
import { hardenCookieOptions } from "../../../lib/cookieOptions";
import { requireRouteUser } from "../../../lib/routeAuth";
import { supabaseAnonKey, supabaseUrl } from "../../../lib/supabaseEnv";

const send = ({ status, body }: MappedAuthError) => NextResponse.json(body, { status });

/**
 * Checks the current password by signing in with it, in a client that never
 * touches this browser's cookies. The auth service itself ignores a wrong
 * current password unless "Require current password" is switched on in the
 * Supabase dashboard (F078), so anyone at an unlocked browser could take over
 * the account.
 */
async function currentPasswordRefusal(
  user: User,
  password: string,
  captchaToken: string
): Promise<MappedAuthError | null> {
  const probe = createClient(supabaseUrl(), supabaseAnonKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: createAuthFetch().authFetch },
  });
  const { error } = await probe.auth.signInWithPassword({
    email: user.email ?? "",
    password,
    options: { captchaToken },
  });
  if (error) {
    logSupabaseError("current_password_check_failed", error);
    return mapAuthError(error, "update_password");
  }
  // End the session the check created, and only that one.
  await probe.auth.signOut({ scope: "local" });
  return null;
}

/**
 * Server-side password update. Requires an active session cookie, and either
 * the current password (/account) or a session that an email link has just
 * opened (/auth/reset-password): a reset link, or a confirmation link that asks
 * for a password (authPassword.ts). Supabase rotates the refresh token on
 * success and the new HttpOnly cookie lands via the hardened setAll path.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 4096);
  if (tooLarge) return tooLarge;

  let body: { password?: unknown; currentPassword?: unknown; captchaToken?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  // A JSON body of `null` parses fine; without this guard `body.password`
  // throws and the route answers a bare 500.
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (!password) {
    return NextResponse.json({ error: "Password is required" }, { status: 400 });
  }
  const refusal = passwordRefusal(password);
  if (refusal) return send(refusal);
  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const captchaToken = typeof body.captchaToken === "string" ? body.captchaToken : "";

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) {
    return auth.response.status === 401 ? send(authMessage("sessionExpired", 401)) : auth.response;
  }
  const { user } = auth;

  // Only the reset form leaves the current password out. When one is given, it
  // is always checked, also just after a reset link was opened.
  let fromResetLink = false;
  if (!currentPassword && req.cookies.get(RECOVERY_COOKIE)?.value === user.id) {
    const { data } = await supabase.auth.getSession();
    fromResetLink = startedWithEmailLink(data.session?.access_token, RECOVERY_MAX_AGE_SECONDS);
  }
  if (!fromResetLink) {
    if (!currentPassword) return send(authMessage("currentPasswordRequired", 400));
    if (!captchaToken) return send(authMessage("captchaRequired", 400));
    const wrong = await currentPasswordRefusal(user, currentPassword, captchaToken);
    if (wrong) return send(wrong);
  }

  const { error } = await supabase.auth.updateUser(
    currentPassword ? { password, current_password: currentPassword } : { password }
  );
  // The account's old password is the visitor's own, and it was not replaced
  // when the address was confirmed: then it may stay.
  const isOwnChoice =
    fromResetLink &&
    error?.code === "same_password" &&
    req.cookies.get(CHOOSE_PASSWORD_COOKIE)?.value === user.id;
  if (error && !isOwnChoice) {
    logSupabaseError("update_password_failed", error);
    return send(mapAuthError(error, "update_password"));
  }

  const res = NextResponse.json({ ok: true });
  // A reset link changes the password once.
  if (fromResetLink) res.cookies.set(RECOVERY_COOKIE, "", { ...hardenCookieOptions(), maxAge: 0 });
  if (req.cookies.has(CHOOSE_PASSWORD_COOKIE)) {
    res.cookies.set(CHOOSE_PASSWORD_COOKIE, "", { ...hardenCookieOptions(), maxAge: 0 });
  }
  return res;
}
