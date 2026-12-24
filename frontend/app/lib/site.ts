import type { Metadata } from "next";

export const SITE_NAME = "Pokéfin";

/**
 * og:locale for every page. Canadian site (.ca domain, CAD figures), English.
 * Product pages replace the layout's openGraph block wholesale, so they must
 * set it again; both import this constant.
 */
export const OG_LOCALE = "en_CA";

/**
 * The address the live site is served from, for everything a search engine or
 * a share card reads: metadataBase, canonical links, og:url, the sitemap and
 * JSON-LD. https://pokefin.ca redirects here.
 *
 * Deliberately not getSiteUrl() from ./siteUrl: that one follows
 * NEXT_PUBLIC_SITE_URL, which must stay on the apex because Supabase only
 * accepts auth email links to that host. A canonical link to a host that
 * redirects tells search engines to index an address that never answers.
 */
export const PUBLIC_ORIGIN = "https://www.pokefin.ca";

/** Absolute URL for a site path. "/" becomes the bare origin, as Next renders it. */
export function absoluteUrl(path: string): string {
  return path === "/" ? PUBLIC_ORIGIN : new URL(path, PUBLIC_ORIGIN).toString();
}

/** For pages that must never appear in search results (auth, account, portfolio). */
export const NO_INDEX: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: true,
};
