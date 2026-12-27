import { getProductSortOrder, sortProducts } from "../utils/sorting";
import { Product, ProductReturnMetrics, ProductVolumeMetrics } from "../types";

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    usd_price: 100,
    url: "",
    last_updated: "2026-01-01T00:00:00Z",
    variant: null,
    sets: {
      name: "Test Set",
      code: "TST",
      release_date: "2026-01-01",
    },
    product_types: {
      id: 1,
      name: "unknown_type",
      label: "Unknown Type",
    },
    ...overrides,
  };
}

describe("getProductSortOrder", () => {
  it("applies the requested product priority order", () => {
    const boosterBox = makeProduct({
      product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    });
    const pkcEtb = makeProduct({
      product_types: { id: 2, name: "etb", label: "Elite Trainer Box" },
      variant: "Pokemon Center Exclusive",
    });
    const etb = makeProduct({
      product_types: { id: 3, name: "etb", label: "Elite Trainer Box" },
    });
    const boosterBundle = makeProduct({
      product_types: { id: 4, name: "booster_bundle", label: "Booster Bundle" },
    });
    const collection = makeProduct({
      product_types: { id: 5, name: "collection_box", label: "Collection Box" },
    });
    const boxSet = makeProduct({
      product_types: { id: 6, name: "box_set", label: "Box Set" },
    });
    const other = makeProduct({
      product_types: { id: 7, name: "tin", label: "Tin" },
    });
    const boosterPack = makeProduct({
      product_types: { id: 8, name: "booster_pack", label: "Booster Pack" },
    });

    expect(getProductSortOrder(boosterBox)).toBeLessThan(getProductSortOrder(pkcEtb));
    expect(getProductSortOrder(pkcEtb)).toBeLessThan(getProductSortOrder(etb));
    // Most of them are a type of their own, not a variant.
    expect(
      getProductSortOrder(
        makeProduct({
          product_types: { id: 9, name: "pokemon_center_etb", label: "Pokemon Center Exclusive Elite Trainer Box" },
        })
      )
    ).toBe(getProductSortOrder(pkcEtb));
    expect(getProductSortOrder(etb)).toBeLessThan(getProductSortOrder(boosterBundle));
    expect(getProductSortOrder(boosterBundle)).toBeLessThan(getProductSortOrder(collection));
    expect(getProductSortOrder(collection)).toBeLessThan(getProductSortOrder(boxSet));
    expect(getProductSortOrder(boxSet)).toBeLessThan(getProductSortOrder(other));
    expect(getProductSortOrder(other)).toBeLessThan(getProductSortOrder(boosterPack));
  });

  it("keeps every type in its place when its label is reworded", () => {
    const types = [
      ["booster_box", "Booster Box", "Display"],
      ["pokemon_center_etb", "Pokemon Center Exclusive Elite Trainer Box", "PC ETB"],
      ["etb", "Elite Trainer Box", "ETB"],
      ["booster_bundle", "Booster Bundle", "Bundle"],
      ["premium_collection", "Premium Collection", "Premium Box"],
      ["three_pack_blister", "3-Pack Blister", "Blister (3 Booster Packs)"],
      ["booster_pack", "Booster Pack", "Pack"],
    ];
    const orders = (label: 1 | 2) =>
      types.map((type, id) => getProductSortOrder(makeProduct({ product_types: { id, name: type[0], label: type[label] } })));
    expect(orders(2)).toEqual(orders(1));
    expect(orders(1)).toEqual([1, 2, 3, 4, 5, 700, 999]);
  });
});

describe("sortProducts", () => {
  it("uses product-type priority as tie-breaker when release date is equal", () => {
    const setReleaseDate = "2026-02-01";

    const products = [
      makeProduct({
        id: 1,
        product_types: { id: 1, name: "booster_pack", label: "Booster Pack" },
        sets: { name: "Set A", code: "A", release_date: setReleaseDate },
      }),
      makeProduct({
        id: 2,
        product_types: { id: 2, name: "etb", label: "Elite Trainer Box" },
        sets: { name: "Set A", code: "A", release_date: setReleaseDate },
      }),
      makeProduct({
        id: 3,
        product_types: { id: 3, name: "booster_box", label: "Booster Box" },
        sets: { name: "Set A", code: "A", release_date: setReleaseDate },
      }),
    ];

    const sorted = sortProducts(products, "release_date", "desc");
    expect(sorted.map((p) => p.id)).toEqual([3, 2, 1]);
  });
});

describe("sortProducts by volume", () => {
  const metrics = (units: number | null): ProductVolumeMetrics => ({
    product_id: 0,
    units_sold_7d: null,
    units_sold_30d: units,
    units_sold_prior_30d: null,
    transaction_count_30d: null,
    active_listings: null,
    total_quantity_available: null,
    lowest_listing_price: null,
    listings_snapshot_date: null,
  });

  const products = [
    makeProduct({ id: 1 }),
    makeProduct({ id: 2 }),
    makeProduct({ id: 3 }),
    makeProduct({ id: 4 }),
  ];
  const volume: Record<number, ProductVolumeMetrics> = {
    1: metrics(40),
    2: metrics(250),
    3: metrics(null),
    // 4 has no metrics row at all
  };

  it("sorts by 30-day units sold descending", () => {
    const sorted = sortProducts(products, "volume", "desc", volume);
    expect(sorted.map((p) => p.id)).toEqual([2, 1, 3, 4]);
  });

  it("sorts ascending and keeps unknown volume last", () => {
    const sorted = sortProducts(products, "volume", "asc", volume);
    expect(sorted.map((p) => p.id)).toEqual([1, 2, 3, 4]);
  });

  it("breaks volume ties with product-type priority", () => {
    const pack = makeProduct({
      id: 10,
      product_types: { id: 8, name: "booster_pack", label: "Booster Pack" },
    });
    const box = makeProduct({
      id: 11,
      product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    });
    const sorted = sortProducts([pack, box], "volume", "desc", {
      10: metrics(5),
      11: metrics(5),
    });
    expect(sorted.map((p) => p.id)).toEqual([11, 10]);
  });
});

describe("sortProducts by release date", () => {
  const dated = (id: number, release_date: string) =>
    makeProduct({ id, sets: { name: `Set ${id}`, code: `S${id}`, release_date } });

  it("orders newest first for desc and oldest first for asc", () => {
    const products = [dated(1, "2024-05-01"), dated(2, "2026-01-15"), dated(3, "2025-03-10")];
    expect(sortProducts(products, "release_date", "desc").map((p) => p.id)).toEqual([2, 3, 1]);
    expect(sortProducts(products, "release_date", "asc").map((p) => p.id)).toEqual([1, 3, 2]);
  });

  it("returns a new array and leaves the input order untouched", () => {
    const products = [dated(1, "2024-05-01"), dated(2, "2026-01-15")];
    const sorted = sortProducts(products, "release_date", "desc");
    expect(sorted).not.toBe(products);
    expect(products.map((p) => p.id)).toEqual([1, 2]);
  });
});

describe("sorting by change", () => {
  const NO_RETURNS = { "1D": null, "7D": null, "1M": null, "3M": null, "6M": null, "1Y": null };
  const withReturns = (id: number, returns: Partial<ProductReturnMetrics>) =>
    makeProduct({ id, returns: { ...NO_RETURNS, ...returns } });
  const products = [
    withReturns(1, { "7D": -2, "3M": 40 }),
    withReturns(2, { "7D": null, "3M": 10 }),
    withReturns(3, { "7D": 6, "3M": -5 }),
    makeProduct({ id: 4, returns: null }),
  ];
  const ids = (list: Product[]) => list.map((product) => product.id);

  it("uses the range that is picked, and puts products without a return last both ways", () => {
    expect(ids(sortProducts(products, "change", "desc", {}, "7D"))).toEqual([3, 1, 2, 4]);
    expect(ids(sortProducts(products, "change", "asc", {}, "7D"))).toEqual([1, 3, 2, 4]);
    expect(ids(sortProducts(products, "change", "desc", {}, "3M"))).toEqual([1, 2, 3, 4]);
  });
});

/** Every order the catalogue could come in is too many; this many different ones will do. */
function shuffles<T>(list: T[], count = 40): T[][] {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: count }, () =>
    list.map((item) => ({ item, at: random() })).sort((a, b) => a.at - b.at).map(({ item }) => item)
  );
}

describe("the order does not depend on the order of the last scrape", () => {
  const BOX = { id: 1, name: "booster_box", label: "Booster Box" };
  const ETB = { id: 2, name: "etb", label: "Elite Trainer Box" };
  const UPC = { id: 4, name: "ultra_premium_collection", label: "Ultra-Premium Collection" };
  const PACK = { id: 3, name: "booster_pack", label: "Booster Pack" };
  const item = (id: number, name: string, release_date: string, type = BOX, variant: string | null = null) =>
    makeProduct({ id, variant, product_types: type, sets: { name, code: name.slice(0, 3), release_date } });
  // White Flare and Black Bolt came out on one day. A date that is not announced
  // arrives as an empty text (lib/marketData.ts).
  const products = [
    item(21, "Black Bolt", "2025-07-18"),
    item(23, "Black Bolt", "2025-07-18", ETB),
    item(20, "Black Bolt", "2025-07-18", PACK),
    item(11, "White Flare", "2025-07-18"),
    item(10, "White Flare", "2025-07-18", PACK),
    item(31, "Scarlet & Violet", "2023-03-31", ETB, "Koraidon"),
    item(30, "Scarlet & Violet", "2023-03-31", ETB, "Miraidon"),
    item(61, "30th Celebration", "2016-11-02", UPC, "Day"),
    item(60, "30th Celebration", "2016-11-02", { id: 5, name: "premium_collection", label: "Premium Collection" }, "Ditto"),
    item(62, "30th Celebration", "2016-11-02", UPC, "Night"),
    item(40, "Evolutions", "2016-11-02"),
    item(41, "Evolutions", "2016-11-02"),
    item(51, "Not announced", ""),
    item(50, "Not announced", "", PACK),
  ];
  const NEWEST_FIRST = [21, 23, 20, 11, 10, 31, 30, 60, 61, 62, 40, 41, 51, 50];

  it.each([
    ["desc", NEWEST_FIRST],
    // The products of a set stay in their order, and no date still goes last.
    ["asc", [60, 61, 62, 40, 41, 31, 30, 21, 23, 20, 11, 10, 51, 50]],
  ] as const)("by release date, %s", (direction, expected) => {
    for (const given of shuffles(products)) {
      expect(sortProducts(given, "release_date", direction).map((p) => p.id)).toEqual(expected);
    }
  });

  it.each(["price", "change", "volume"] as const)("by %s, when it is the same or not known", (key) => {
    const some = products.map((p) => (p.id === 40 ? p : { ...p, usd_price: null }));
    // Only the price of 40 is known; the changes and the sales of none are.
    const expected = key === "price" ? [40, ...NEWEST_FIRST.filter((id) => id !== 40)] : NEWEST_FIRST;
    for (const given of shuffles(some)) {
      for (const direction of ["asc", "desc"] as const) {
        expect(sortProducts(given, key, direction).map((p) => p.id)).toEqual(expected);
      }
    }
  });
});
