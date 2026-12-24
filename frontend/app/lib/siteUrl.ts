/**
 * Canonical absolute site URL for links that leave the app (auth emails).
 * Never derived from the request Host or from window.location (audit M-3):
 * only from NEXT_PUBLIC_SITE_URL, which is inlined at build time.
 */
const FALLBACK_SITE_URL = "https://pokefin.ca";

export function getSiteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const base = raw && /^https?:\/\/[^/]+/.test(raw) ? raw : FALLBACK_SITE_URL;
  return base.replace(/\/+$/, "");
}

/** Absolute URL of the PKCE callback, with an optional same-origin `next` path. */
export function authCallbackUrl(next?: string): string {
  const url = new URL("/auth/callback", `${getSiteUrl()}/`);
  if (next) url.searchParams.set("next", next);
  return url.toString();
}
