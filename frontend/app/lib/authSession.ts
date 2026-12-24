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
