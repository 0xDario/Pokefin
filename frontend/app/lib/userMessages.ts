/**
 * Fixed, user-facing text for failed calls to Pokéfin's own /api routes
 * (review F103). UI code shows these, never err.message or a server's raw
 * body text; log the original with logCaughtError instead.
 *
 * Pure module: safe to import from client components and jsdom tests.
 */
import { AUTH_MESSAGES } from "./authErrors";

export const NETWORK_ERROR_MESSAGE =
  "We couldn't reach Pokéfin. Check your connection and try again.";

export const TOO_MANY_REQUESTS_MESSAGE = "Too many requests. Please wait a minute and try again.";

/** Our 403s come from the CSRF / origin gate (app/lib/csrf.ts). */
export const BLOCKED_REQUEST_MESSAGE =
  "This request was blocked. Refresh the page and try again.";

export function apiFailureMessage(status: number, fallback: string): string {
  if (status === 401) return AUTH_MESSAGES.sessionExpired;
  if (status === 403) return BLOCKED_REQUEST_MESSAGE;
  if (status === 429) return AUTH_MESSAGES.rateLimited;
  return fallback;
}
