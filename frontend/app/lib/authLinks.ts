import { createHash } from "node:crypto";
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

const LINK_ID_RE = /^[0-9a-f]{16}$/;

/** Tells links apart without revealing the token. */
export const emailLinkId = (tokenHash: string) =>
  createHash("sha256").update(tokenHash).digest("hex").slice(0, 16);

export const isEmailLinkId = (value: unknown): value is string =>
  typeof value === "string" && LINK_ID_RE.test(value);

/** The page with the button for one opened link. */
export const openLinkPath = (linkId: string, error?: "unavailable") =>
  `${EMAIL_LINK_PATH}?link=${linkId}${error ? `&error=${error}` : ""}`;

export function linkFailure(error: unknown): LinkFailure {
  if (isAuthPKCECodeVerifierMissingError(error)) return "other_browser";
  if (isAuthApiError(error)) {
    if (error.code === "bad_code_verifier") return "other_browser";
    if (error.code === "user_banned") return "suspended";
    // 402: Supabase has paused the whole project. That says nothing about the link.
    return error.status === 429 || error.status === 402 ? "unavailable" : "invalid";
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

/** The value of a link's cookie, or null when the link is not one of ours. */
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
