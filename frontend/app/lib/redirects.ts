import { stripControlChars } from "./validation";

// Only for resolving relative paths; never navigated to.
const BASE = "https://return-to.invalid";

// No address on the site comes close. A very long one makes the server refuse
// the request, which the visitor would see as an error page.
const MAX_LENGTH = 2048;

/**
 * Validate a user-supplied redirect target. Returns a same-origin relative
 * path, or "/" for anything else. Also used by app/auth/callback/route.ts,
 * which must accept /auth/... targets because password recovery is routed
 * through next=/auth/reset-password.
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  // Strip ASCII control characters (CR/LF can split log lines or
  // headers if the value is ever propagated).
  const cleaned = stripControlChars(raw);
  if (!cleaned.startsWith("/") || cleaned.length > MAX_LENGTH) return "/";
  try {
    // Judge and return the address the browser would end up at, not the text
    // we were given: "/.//evil.com" becomes "//evil.com", which is another site.
    const url = new URL(cleaned, BASE);
    if (url.origin !== BASE) return "/";
    // No page has an empty path segment or a backslash, encoded or not.
    if (/\/\/|\\/.test(decodeURIComponent(url.pathname))) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

// Never a post-login destination: /auth/* would loop the user back onto the
// sign-in pages, /api/* is not a page.
const NON_RETURN_PREFIXES = ["/auth", "/api"];

/**
 * Where to send the user after a successful password sign-in. Same rules as
 * safeNextPath, plus: never back onto /auth/* or /api/*.
 */
export function safeReturnToPath(raw: string | null | undefined): string {
  const safe = safeNextPath(raw);
  // Decoded, so that "/%61uth/login" is caught too.
  const pathOnly = decodeURIComponent(safe.split(/[?#]/, 1)[0]).toLowerCase();
  const blocked = NON_RETURN_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
  return blocked ? "/" : safe;
}

/** Pages for signed-in visitors only: proxy.ts guards them, and useSessionGate leaves them. */
export const needsSession = (path: string): boolean => /^\/(?:account|portfolio)(?:\/|$)/.test(path);

/**
 * A sign-in page's address, carrying the page to return to in `next` (the same
 * parameter proxy.ts sets). A target that would be rejected after sign-in is
 * dropped here too.
 */
export function withNext(authPath: string, returnTo: string | null | undefined): string {
  const target = safeReturnToPath(returnTo);
  return target === "/" ? authPath : `${authPath}?next=${encodeURIComponent(target)}`;
}

export const loginPathWithNext = (returnTo: string) => withNext("/auth/login", returnTo);
export const signupPathWithNext = (returnTo: string) => withNext("/auth/signup", returnTo);
