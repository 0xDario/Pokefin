import type { Metadata } from "next";
import type { Product } from "../../components/ProductPrices/types";
import { isListingsSnapshotFresh } from "../../lib/marketPulse";
import { hasCurrentPrice } from "../../lib/priceGuard";
import { absoluteUrl, NO_INDEX, OG_LOCALE, SITE_NAME } from "../../lib/site";

// Canonical positive integers only: "42", never "042", "4.2e1", "0x2a" or
// " 42". Number() accepts all of those, which served the same product under
// several URLs.
const PRODUCT_ID_RE = /^[1-9]\d{0,15}$/;

export function parseProductId(raw: string): number | null {
  if (!PRODUCT_ID_RE.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

export function productPath(id: number): string {
  return `/product/${id}`;
}

// Moved from page.tsx (was :31-37), unchanged.
export function getProductLabel(product: Product) {
  return (
    product.product_types?.label ||
    product.product_types?.name ||
    "Unknown Product"
  );
}

/** "Prismatic Evolutions Elite Trainer Box (Pokemon Center)". */
export function getProductDisplayName(product: Product): string {
  const setName = product.sets?.name ?? "Unknown Set";
  const variant = product.variant ? ` (${product.variant})` : "";
  return `${setName} ${getProductLabel(product)}${variant}`;
}

// Used by generateMetadata and by ./not-found.tsx: depending on whether the
// response streams, Next takes the 404's head from one or the other.
export const PRODUCT_NOT_FOUND_METADATA: Metadata = {
  title: "Product not found",
  robots: NO_INDEX,
  // No canonical on an error page (the layout's "./" would point at the bad URL).
  alternates: { canonical: null },
};

export function buildProductMetadata(product: Product): Metadata {
  const name = getProductDisplayName(product);
  const setName = product.sets?.name ?? "Unknown Set";
  const label = getProductLabel(product);
  const path = productPath(product.id);
  return {
    // Bare title: the root layout template appends " · Pokéfin".
    title: name,
    // "Daily", never "Live": prices are scraped once a day (WP03).
    description: `Daily TCGplayer Market Price, returns, volatility and price history for ${setName} ${label}.`,
    // Explicit, from the product's own id, so any alias URL canonicalises here.
    alternates: { canonical: path },
    // Replaces the layout's openGraph block wholesale, so repeat siteName,
    // locale and url. og:title and og:description are filled from
    // title/description.
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: OG_LOCALE,
      url: path,
      // image_url values are absolute storage URLs (main.py uploads them).
      // WP37 replaces this with a file-based opengraph-image per product.
      ...(product.image_url
        ? { images: [{ url: product.image_url, alt: name }] }
        : {}),
    },
    // Product photos are roughly square; the large card would crop them.
    // WP37 switches this to summary_large_image with its share images.
    twitter: { card: "summary" },
  };
}

/** The listings fields this module reads (ProductDetail["listings"] has them). */
export type ListingsSnapshotFields = {
  active_listings: number | null;
  lowest_listing_price: number | null;
  snapshot_date: string | null;
};

export type ListingsOffer = {
  /**
   * Asking price, without its shipping, of the listing that is cheapest once
   * shipping is counted, USD. main.py asks TCGplayer for the first listing by
   * price plus shipping, so one with a lower price and dear shipping can
   * exist: never call this the lowest price before shipping.
   */
  lowPrice: number;
  /** Active TCGplayer listings in the snapshot. */
  offerCount: number;
};

/**
 * The marketplace offer summary Pokéfin may publish, or null. Requires a
 * current price (hasCurrentPrice: a product whose price is withheld publishes
 * no price of any kind) AND a listings snapshot at most 3 days old
 * (isListingsSnapshotFresh, the same gate as the page's "Active listings"
 * tile), with a positive lowest ask and at least one listing.
 * The page uses the same function for the visible "Cheapest TCGplayer
 * listing" line (step 7b), so the JSON-LD never states a number the page hides.
 */
export function getListingsOffer(
  product: Product,
  listings: ListingsSnapshotFields | null | undefined,
  now: Date = new Date()
): ListingsOffer | null {
  if (!hasCurrentPrice(product) || !listings) return null;
  if (!isListingsSnapshotFresh(listings.snapshot_date, now)) return null;
  const lowPrice = listings.lowest_listing_price;
  const offerCount = listings.active_listings;
  if (typeof lowPrice !== "number" || !Number.isFinite(lowPrice) || lowPrice <= 0) {
    return null;
  }
  if (typeof offerCount !== "number" || !Number.isSafeInteger(offerCount) || offerCount <= 0) {
    return null;
  }
  return { lowPrice, offerCount };
}

/** product.url when it is an absolute https URL (the TCGplayer page), else undefined. */
function marketplaceUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

type JsonLd = Record<string, unknown>;

/**
 * schema.org Product for /product/[id].
 *
 * `offers` is an AggregateOffer describing TCGplayer's listings (cheapest
 * one, number of listings, link to the TCGplayer page), present only when
 * getListingsOffer returns one. Never an `Offer` with Pokéfin's URL: that
 * would state that Pokéfin sells the item at that price. Without a fresh
 * snapshot `offers` is omitted. The Market Price stays in the visible page,
 * not in `offers`.
 */
export function buildProductJsonLd(
  product: Product,
  listings: ListingsSnapshotFields | null | undefined,
  now: Date = new Date()
): JsonLd {
  const jsonLd: JsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: getProductDisplayName(product),
    url: absoluteUrl(productPath(product.id)),
    category: getProductLabel(product),
    brand: { "@type": "Brand", name: "Pokémon" },
  };
  if (product.image_url) jsonLd.image = [product.image_url];
  if (product.sku) jsonLd.sku = product.sku;
  const offer = getListingsOffer(product, listings, now);
  if (offer) {
    const sellerUrl = marketplaceUrl(product.url);
    jsonLd.offers = {
      "@type": "AggregateOffer",
      lowPrice: offer.lowPrice.toFixed(2),
      priceCurrency: "USD",
      offerCount: offer.offerCount,
      // The TCGplayer product page, where the listings are. Omitted when
      // product.url is not an https URL; never Pokéfin's own URL.
      ...(sellerUrl ? { url: sellerUrl } : {}),
    };
  }
  return jsonLd;
}

/**
 * JSON for a <script type="application/ld+json"> body. Escaping "<" stops a
 * product or set name containing "</script>" from closing the tag.
 */
export function serializeJsonLd(data: JsonLd): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
