/**
 * How long the browser waits for an answer about the account. A connection that
 * is dead but still open never fails by itself, and would leave the visitor
 * looking at a spinner. Longer than our routes may take (see authFetch.ts).
 */
export const SESSION_CHECK_LIMIT_MS = 10_000;
export const ACCOUNT_REQUEST_LIMIT_MS = 30_000;
