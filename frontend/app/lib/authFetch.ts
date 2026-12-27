/**
 * The `fetch` our server-side Supabase clients use, and the rule for which
 * session cookies they may delete.
 *
 * Two things auth-js does on its own are wrong for visitors:
 * - It waits for the auth service without a time limit, and retries a failed
 *   token refresh for up to 30 seconds. A page then never loads.
 * - It deletes the session when a token refresh is answered with 429, or by
 *   something in front of the auth service, although the session is still valid.
 *   The visitor is signed out for good.
 *
 * So every auth request gets a time limit, a refresh is retried once at most,
 * and a refresh that got no real answer is remembered: the session cookies are
 * then left alone (`keepsSession`). Reads and writes of data get a limit too,
 * shorter than the browser's own (portfolioApi.ts), so that it hears from us.
 */
import { saysSignedOut } from "./authSession";
import { isAbort } from "./requests";

export const CHECK_TIMEOUT_MS = 4_000;
const DATA_TIMEOUT_MS = 20_000;
/** Sign-up and password reset wait for the auth service to send an email. */
const ACTION_TIMEOUT_MS = 20_000;
const REFRESH_RETRY_DELAY_MS = 200;

type CookieToSet = { value: string };

export function createAuthFetch(checkTimeoutMs = CHECK_TIMEOUT_MS) {
  let refreshUnanswered = false;

  const refresh = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetchWithin(checkTimeoutMs, input, init);
        if (res.ok || (await saysSignedOut(res.clone()))) return res;
        if (res.status < 500 || attempt > 0) break;
      } catch (err) {
        if (attempt > 0 || isAbort(err)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, REFRESH_RETRY_DELAY_MS));
    }
    refreshUnanswered = true;
    // A 429 is the one answer auth-js neither retries nor takes for "signed
    // out" once it has passed through isAuthoritativeSignedOut().
    return Response.json(
      { code: "over_request_rate_limit", message: "Session refresh unavailable" },
      { status: 429, headers: { "X-Supabase-Api-Version": "2024-01-01" } }
    );
  };

  const authFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/auth/v1/")) return fetchWithin(DATA_TIMEOUT_MS, input, init);
    if (url.includes("grant_type=refresh_token")) return refresh(input, init);
    const isCheck = /\/auth\/v1\/(?:user|logout)(?:\?|$)/.test(url) && init?.method !== "PUT";
    return fetchWithin(isCheck ? checkTimeoutMs : ACTION_TIMEOUT_MS, input, init);
  };

  /** The cookies to write: no deletions after a refresh that got no answer. */
  const keepsSession = <T extends CookieToSet>(cookies: T[]): T[] =>
    refreshUnanswered ? cookies.filter(({ value }) => value !== "") : cookies;

  return { authFetch, keepsSession };
}

function fetchWithin(ms: number, input: RequestInfo | URL, init?: RequestInit) {
  const limit = AbortSignal.timeout(ms);
  return fetch(input, {
    ...init,
    signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit,
  });
}
