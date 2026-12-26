/**
 * How long the browser waits for an answer about the account. A connection that
 * is dead but still open never fails by itself, and would leave the visitor
 * looking at a spinner. Our own routes should answer sooner, so that the browser
 * hears from them what went wrong (see authFetch.ts).
 */
export const SESSION_CHECK_LIMIT_MS = 10_000;
/**
 * The session check reads the profile last, and answers without it when the
 * database is slow. That answer has to arrive within the limit above.
 */
export const PROFILE_READ_LIMIT_MS = 3_000;
export const ACCOUNT_REQUEST_LIMIT_MS = 30_000;
