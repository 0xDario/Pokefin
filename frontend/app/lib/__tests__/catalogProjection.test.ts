import { toCatalogProduct, toCatalogProducts, toVolumeSummaries, withHistoryMetrics } from "../catalogProjection";
import type { Product, ProductVolumeMetrics } from "../../components/ProductPrices/types";

const FULL: Product = {
  id: 1,
  usd_price: 449.95,
  url: "https://example.com/1",
  price_recorded_at: "2026-09-25T04:00:00",
  last_updated: "2026-09-25T04:00:01",
  variant: "Pokemon Center",
  image_url: "https://example.com/1.jpg",
  sku: "SKU-1",
  sets: {
    id: 7,
    name: "Set",
    code: "S7",
    era_number: "SV3.5",
    release_date: "2026-01-01",
    expansion_type: "Main Series",
    generation_id: 9,
    generations: { id: 9, name: "Scarlet & Violet" },
  },
  product_types: { id: 3, name: "booster_box", label: "Booster Box" },
  returns: { "1D": 5.85649798051793, "7D": -0.004, "1M": null, "3M": 12.345, "6M": -7.0999, "1Y": 100 },
};

it("drops what the catalog pages never read and keeps the rest", () => {
  const slim = toCatalogProduct(FULL);
  expect(slim).toEqual({
    id: 1,
    usd_price: 449.95,
    url: "https://example.com/1",
    price_recorded_at: "2026-09-25",
    last_updated: "2026-09-25T04:00:01",
    variant: "Pokemon Center",
    image_url: "https://example.com/1.jpg",
    sets: {
      name: "Set",
      code: "S7",
      era_number: "SV3.5",
      release_date: "2026-01-01",
      expansion_type: "Main Series",
      generations: { name: "Scarlet & Violet" },
    },
    product_types: { id: 3, name: "booster_box", label: "Booster Box" },
    returns: { "1D": 5.86, "7D": 0, "1M": null, "3M": 12.35, "6M": -7.1, "1Y": 100 },
  });
  expect(slim).not.toHaveProperty("sku");
  expect(slim.sets).not.toHaveProperty("id");
  expect(slim.sets).not.toHaveProperty("generation_id");
  expect(slim.sets?.generations).not.toHaveProperty("id");
  expect(JSON.stringify(slim).length).toBeLessThan(JSON.stringify(FULL).length);
});

it("never turns a tiny loss into -0", () => {
  expect(Object.is(toCatalogProduct(FULL).returns!["7D"], 0)).toBe(true);
});

it.each(["2026-08-01T04:00:00", null, undefined])(
  "keeps when a product without a current price was last priced (%s)",
  (price_recorded_at) => {
    const slim = toCatalogProduct({ ...FULL, usd_price: null, returns: null, price_recorded_at });
    expect(slim.price_recorded_at).toBe(price_recorded_at);
    expect("price_recorded_at" in slim).toBe(price_recorded_at !== undefined);
  }
);

it.each([null, undefined])("claims no day for a price without one (%s)", (price_recorded_at) => {
  // null would say that the product was never priced.
  expect(toCatalogProduct({ ...FULL, price_recorded_at })).not.toHaveProperty("price_recorded_at");
});

it("passes missing parts through", () => {
  const [slim] = toCatalogProducts([{ ...FULL, sets: null, returns: null }]);
  expect(slim.sets).toBeNull();
  expect(slim.returns).toBeNull();
  const bare = toCatalogProduct({ ...FULL, sets: { name: "Set", code: "S7", era_number: null, release_date: "2026-01-01" } });
  expect(Object.keys(bare.sets!).sort()).toEqual(["code", "name", "release_date"]);
});

it("keeps the two volume fields of every row", () => {
  const row = (product_id: number, units: number | null): ProductVolumeMetrics => ({
    product_id,
    units_sold_7d: 1,
    units_sold_30d: units,
    units_sold_prior_30d: units,
    transaction_count_30d: 2,
    active_listings: 3,
    total_quantity_available: 4,
    lowest_listing_price: 5,
    listings_snapshot_date: "2026-09-25",
  });
  expect(toVolumeSummaries({ 1: row(1, 6), 2: row(2, null) })).toEqual({
    1: { units_sold_30d: 6, units_sold_prior_30d: 6 },
    2: { units_sold_30d: null, units_sold_prior_30d: null },
  });
});

it("adds the history figures as displayed, and leaves a product without them alone", () => {
  const other = { ...FULL, id: 2 };
  const [first, second] = withHistoryMetrics([FULL, other], {
    1: { cagr: -21.4811, maxDrawdown: 4.8649, volatility30d: null, last7Days: [9.99, 10] },
  });
  expect(first).toEqual({
    ...FULL,
    historyMetrics: { cagr: -21.48, maxDrawdown: 4.86, volatility30d: null, last7Days: [9.99, 10] },
  });
  expect(second).toBe(other);
});
