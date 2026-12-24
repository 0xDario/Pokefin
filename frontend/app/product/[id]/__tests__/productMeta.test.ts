import type { Product } from "../../../components/ProductPrices/types";
import { NO_INDEX } from "../../../lib/site";
import {
  buildProductJsonLd,
  buildProductMetadata,
  getListingsOffer,
  parseProductId,
  PRODUCT_NOT_FOUND_METADATA,
  serializeJsonLd,
  type ListingsSnapshotFields,
} from "../productMeta";

const IMAGE = "https://x.supabase.co/storage/v1/object/public/products/42.png";
const PRODUCT = {
  id: 42,
  usd_price: 59.99,
  url: "https://www.tcgplayer.com/product/42",
  last_updated: "2026-09-29T04:00:00",
  variant: "Pokemon Center",
  image_url: IMAGE,
  sets: { name: "Prismatic Evolutions", code: "PRE", release_date: "2025-01-17" },
  product_types: { id: 2, name: "elite_trainer_box", label: "Elite Trainer Box" },
} as Product;
const NAME = "Prismatic Evolutions Elite Trainer Box (Pokemon Center)";

describe("parseProductId", () => {
  it("accepts a plain positive integer", () => {
    expect(parseProductId("42")).toBe(42);
  });

  it.each([
    "042", "4.2", "4.2e1", "1e3", "0x2a", " 42", "42 ", "-1", "0", "", "abc",
    "9999999999999999", // past Number.MAX_SAFE_INTEGER
    "12345678901234567",
  ])("rejects %j", (raw) => {
    expect(parseProductId(raw)).toBeNull();
  });
});

describe("buildProductMetadata", () => {
  it("describes the product, with its own address and picture", () => {
    expect(buildProductMetadata(PRODUCT)).toEqual({
      // No "Pokéfin": the root layout's template adds it.
      title: NAME,
      description:
        "Daily TCGplayer Market Price, returns, volatility and price history for Prismatic Evolutions Elite Trainer Box (Pokemon Center).",
      alternates: { canonical: "/product/42" },
      openGraph: {
        type: "website",
        siteName: "Pokéfin",
        locale: "en_CA",
        url: "/product/42",
        images: [{ url: IMAGE, alt: NAME }],
      },
      twitter: { card: "summary" },
    });
  });

  it("names no picture when there is none", () => {
    const meta = buildProductMetadata({ ...PRODUCT, image_url: null });
    expect(meta.openGraph).not.toHaveProperty("images");
  });

  it("keeps a missing product out of search results, without a canonical address", () => {
    expect(PRODUCT_NOT_FOUND_METADATA).toEqual({
      title: "Product not found",
      robots: NO_INDEX,
      alternates: { canonical: null },
    });
  });
});

describe("the TCGplayer offer", () => {
  const NOW = new Date(2026, 8, 30, 12, 0, 0);
  const FRESH = { active_listings: 12, lowest_listing_price: 54.5, snapshot_date: "2026-09-29" };
  const jsonLd = (listings: ListingsSnapshotFields | null, product = PRODUCT) =>
    buildProductJsonLd(product, listings, NOW);

  it("is a summary of TCGplayer's listings, not something Pokéfin sells", () => {
    expect(getListingsOffer(PRODUCT, FRESH, NOW)).toEqual({ lowPrice: 54.5, offerCount: 12 });
    const result = jsonLd(FRESH);
    expect(result).toMatchObject({
      "@type": "Product",
      name: NAME,
      url: "https://www.pokefin.ca/product/42",
      image: [IMAGE],
      offers: {
        "@type": "AggregateOffer",
        lowPrice: "54.50",
        priceCurrency: "USD",
        offerCount: 12,
        url: "https://www.tcgplayer.com/product/42",
      },
    });
    const offers = JSON.stringify(result.offers);
    expect(offers).not.toContain("pokefin");
    expect(offers).not.toContain("59.99");
    expect(offers).not.toContain('"@type":"Offer"');
  });

  it("is there for a snapshot of 3 days ago and gone for one of 4", () => {
    expect(jsonLd({ ...FRESH, snapshot_date: "2026-09-27" })).toHaveProperty("offers");
    expect(jsonLd({ ...FRESH, snapshot_date: "2026-09-26" })).not.toHaveProperty("offers");
    expect(getListingsOffer(PRODUCT, { ...FRESH, snapshot_date: "2026-09-26" }, NOW)).toBeNull();
  });

  it.each<[string, ListingsSnapshotFields | null, Partial<Product>]>([
    ["no snapshot", null, {}],
    ["a withheld price", FRESH, { usd_price: null }],
    ["no snapshot date", { ...FRESH, snapshot_date: null }, {}],
    ["no lowest price", { ...FRESH, lowest_listing_price: null }, {}],
    ["a lowest price of 0", { ...FRESH, lowest_listing_price: 0 }, {}],
    ["a negative lowest price", { ...FRESH, lowest_listing_price: -1 }, {}],
    ["no listing count", { ...FRESH, active_listings: null }, {}],
    ["no listings", { ...FRESH, active_listings: 0 }, {}],
    ["a fractional listing count", { ...FRESH, active_listings: 2.5 }, {}],
  ])("is left out with %s", (_label, listings, overrides) => {
    const product = { ...PRODUCT, ...overrides };
    expect(getListingsOffer(product, listings, NOW)).toBeNull();
    expect(jsonLd(listings, product)).not.toHaveProperty("offers");
  });

  it.each(["", "http://www.tcgplayer.com/product/42"])("has no link when the product's is %j", (url) => {
    const { offers } = jsonLd(FRESH, { ...PRODUCT, url });
    expect(offers).toBeDefined();
    expect(offers).not.toHaveProperty("url");
  });

  it("names no picture when there is none", () => {
    expect(jsonLd(FRESH, { ...PRODUCT, image_url: null })).not.toHaveProperty("image");
  });
});

it("cannot be broken out of with a product name", () => {
  const name = "</script><script>alert(1)</script>";
  const product = { ...PRODUCT, variant: null, sets: { ...PRODUCT.sets!, name } };
  const output = serializeJsonLd(buildProductJsonLd(product, null));
  expect(output).not.toContain("<");
  expect(JSON.parse(output).name).toBe(`${name} Elite Trainer Box`);
});
