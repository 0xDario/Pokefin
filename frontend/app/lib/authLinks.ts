import {
  isAuthApiError,
  isAuthPKCECodeVerifierMissingError,
  isAuthRetryableFetchError,
} from "@supabase/supabase-js";
import { LINK_FAILURE_CODE, type LinkFailure } from "./linkFailure";

/**
 * Links from our emails, for the two routes that open them (app/auth/callback
 * and app/auth/confirm).
 */
export const RESET_PASSWORD_PATH = "/auth/reset-password";
export const EMAIL_LINK_PATH = "/auth/open-link";

export type EmailLinkType = "email" | "recovery";

export function linkFailure(error: unknown): LinkFailure {
  if (isAuthPKCECodeVerifierMissingError(error)) return "other_browser";
  if (isAuthApiError(error)) {
    if (error.code === "bad_code_verifier") return "other_browser";
    return error.status === 429 ? "unavailable" : "invalid";
  }
  return isAuthRetryableFetchError(error) ? "unavailable" : "invalid";
}

/**
 * The page that explains a failed link. `type` is null when the link arrived
 * without our own parameters, so nobody can tell what it was for.
 */
export function failedLinkPath(type: EmailLinkType | null, failure: LinkFailure): string {
  if (type === "recovery") return `${RESET_PASSWORD_PATH}?error=${LINK_FAILURE_CODE[failure]}`;
  // The auth service confirms the address before it sends the visitor to us.
  if (type === "email" && failure === "other_browser") return "/auth/login?notice=confirmed";
  return `/auth/login?error=${LINK_FAILURE_CODE[failure]}`;
}

/** The value of EMAIL_LINK_COOKIE, or null when the link is not one of ours. */
export function encodeEmailLink(type: string | null, tokenHash: string | null): string | null {
  // "signup" is Supabase's older name for the confirmation link.
  const kind = type === "recovery" ? "recovery" : type === "email" || type === "signup" ? "email" : null;
  if (!kind || !tokenHash || !/^[\w-]{16,256}$/.test(tokenHash)) return null;
  return `${kind}.${tokenHash}`;
}

export function decodeEmailLink(
  value: string | null | undefined
): { type: EmailLinkType; tokenHash: string } | null {
  const [type, tokenHash] = (value ?? "").split(".");
  if ((type !== "email" && type !== "recovery") || !tokenHash) return null;
  return { type, tokenHash };
}
