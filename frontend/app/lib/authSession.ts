import { combineChunks, stringFromBase64URL } from "@supabase/ssr";
import { isAuthApiError, isAuthSessionMissingError } from "@supabase/supabase-js";
import { isSessionCookie } from "./authCookies";

/**
 * Every code with which the auth service says no to an access token (GET /user)
 * or a refresh token (POST /token): read from its source, v2.200.0, and tried.
 * Its other refusals (too many requests, a conflict with a second renewal), and
 * whatever answers in its place without such a code (402 when the project is
 * over its quota, a firewall's 403), say nothing about the session.
 */
const SIGNED_OUT_CODES: ReadonlySet<unknown> = new Set([
  "bad_jwt",
  "no_authorization",
  "refresh_token_already_used",
  "refresh_token_not_found",
  "session_expired",
  "session_not_found",
  "user_banned",
  "user_not_found",
  "validation_failed", // A refresh token that is none.
]);

/**
 * True when a failed supabase.auth.getUser() really means "no valid session":
 * there is no cookie, or the auth service itself rejected the token. False for
 * everything else. That is an outage, and must never sign the user out.
 */
export function isAuthoritativeSignedOut(error: unknown): boolean {
  if (!error || isAuthSessionMissingError(error)) return true;
  return isAuthApiError(error) && SIGNED_OUT_CODES.has(error.code);
}

/** The same for the auth service's answer itself, whose body this reads. */
export async function saysSignedOut(answer: Response): Promise<boolean> {
  const body = (await answer.json().catch(() => null)) as { code?: unknown; error_code?: unknown } | null;
  return SIGNED_OUT_CODES.has(body?.code) || SIGNED_OUT_CODES.has(body?.error_code);
}

/** auth-js renews a session this long before it expires (EXPIRY_MARGIN_MS). */
const RENEWAL_MARGIN_MS = 90_000;

/**
 * Whether a request with these cookies makes our server ask the auth service to
 * renew a session. Anybody can write such a cookie, so this decides only what
 * the request counts against.
 */
export async function needsRenewal(cookies: Array<{ name: string; value: string }>): Promise<boolean> {
  const values = new Map(cookies.map(({ name, value }) => [name, value]));
  const keys = new Set([...values.keys()].filter(isSessionCookie).map((name) => name.replace(/\.\d+$/, "")));
  for (const key of keys) {
    const value = (await combineChunks(key, (name) => values.get(name))) ?? "";
    try {
      const session = JSON.parse(value.startsWith("base64-") ? stringFromBase64URL(value.slice(7)) : value);
      const expiresAt = Number(session?.expires_at);
      if (expiresAt && expiresAt * 1000 - Date.now() < RENEWAL_MARGIN_MS) return true;
    } catch {
      // auth-js cannot read it either: no session.
    }
  }
  return false;
}

/** True when the session is well formed but its account has been deleted. */
export function isAccountGone(error: unknown): boolean {
  return isAuthApiError(error) && error.code === "user_not_found";
}

// GoTrue's names for a session that began with an email link: "recovery" for a
// PKCE reset link, "email/signup" for a PKCE confirmation link, "otp" for a
// token_hash link.
const EMAIL_LINK_METHODS = new Set(["recovery", "email/signup", "otp"]);

/**
 * Whether this access token belongs to a session that began with an email link
 * at most `maxAgeSeconds` ago. Reads the claims without checking the
 * signature: only for a token that getUser() has just accepted.
 */
export function startedWithEmailLink(
  accessToken: string | undefined,
  maxAgeSeconds: number,
  now = Date.now()
): boolean {
  try {
    const payload = (accessToken ?? "").split(".")[1];
    const claims: { amr?: Array<{ method?: string; timestamp?: number }> } = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
    return (claims.amr ?? []).some(
      ({ method, timestamp }) =>
        EMAIL_LINK_METHODS.has(method ?? "") && now / 1000 - (timestamp ?? 0) <= maxAgeSeconds
    );
  } catch {
    return false;
  }
}
