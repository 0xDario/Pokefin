import { isAuthApiError, isAuthSessionMissingError } from "@supabase/supabase-js";

/**
 * True when a failed supabase.auth.getUser() really means "no valid session"
 * (no cookie, or GoTrue rejected the token with a 4xx other than 429).
 * False for network failures, 5xx and 429: those say nothing about the session
 * and must never sign the user out.
 */
export function isAuthoritativeSignedOut(error: unknown): boolean {
  if (!error) return true;
  if (isAuthSessionMissingError(error)) return true;
  if (isAuthApiError(error)) {
    const status = error.status ?? 0;
    return status >= 400 && status < 500 && status !== 429;
  }
  return false;
}

/** True when the session is well formed but its account has been deleted. */
export function isAccountGone(error: unknown): boolean {
  return isAuthApiError(error) && error.code === "user_not_found";
}

// GoTrue's names for a session that began with an email link: "recovery" for a
// PKCE reset link, "otp" for a token_hash link.
const EMAIL_LINK_METHODS = new Set(["recovery", "otp"]);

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
