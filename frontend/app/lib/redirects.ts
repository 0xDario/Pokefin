import { stripControlChars } from "./validation";

/**
 * Validate a user-supplied redirect target. Returns a same-origin relative
 * path, or "/" for anything else. Moved unchanged from
 * app/auth/callback/route.ts, which still uses it: the callback must accept
 * /auth/... targets because password recovery is routed through
 * next=/auth/reset-password.
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  // Strip ASCII control characters (CR/LF can split log lines or
  // headers if the value is ever propagated).
  const cleaned = stripControlChars(raw);
  // Only allow same-origin relative paths beginning with a single
  // forward slash. Block protocol-relative ("//evil"), URL-encoded
  // slashes, backslashes, and anything that decodes to a network-path
  // reference.
  if (!cleaned.startsWith("/")) return "/";
  if (cleaned.startsWith("//") || cleaned.startsWith("/\\")) return "/";
  try {
    const decoded = decodeURIComponent(cleaned);
    if (decoded.startsWith("//") || decoded.startsWith("/\\")) return "/";
  } catch {
    return "/";
  }
  return cleaned;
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
  if (safe === "/") return "/";
  let pathOnly: string;
  try {
    // URL() drops ?query and #hash and resolves "..", "%2e%2e" and "\" the
    // way the router will ("/portfolio/../auth/login" is "/auth/login");
    // decodeURIComponent then catches "/%61uth/login". The base is never
    // used for navigation.
    pathOnly = decodeURIComponent(
      new URL(safe, "https://return-to.invalid").pathname
    ).toLowerCase();
  } catch {
    return "/";
  }
  const blocked = NON_RETURN_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
  return blocked ? "/" : safe;
}

/**
 * The login URL for a client-side auth gate, carrying the page to return to
 * in `next` (the same parameter proxy.ts sets). A target that would be
 * rejected after sign-in is dropped here too.
 */
export function loginPathWithNext(returnTo: string): string {
  const target = safeReturnToPath(returnTo);
  if (target === "/") return "/auth/login";
  return `/auth/login?next=${encodeURIComponent(target)}`;
}
