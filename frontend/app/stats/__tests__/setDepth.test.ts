import type { Product, ProductVolumeMetrics } from "../../components/ProductPrices/types";
import { buildSetDepths, setDepthOf } from "../setDepth";

let id = 0;
const inSet = (name: string, prices: Array<number | null>): Product[] =>
  prices.map((usd_price) => ({
    id: ++id,
    usd_price,
    url: "",
    last_updated: "",
    sets: { name, code: name.slice(0, 3).toUpperCase(), release_date: "2014-02-05" },
  }));
const sold = (products: Product[], units: Array<number | null>) =>
  Object.fromEntries(
    products.map((product, i) => [product.id, { units_sold_30d: units[i] } as ProductVolumeMetrics])
  );

const thin = inSet("XY", [10499.99, null, 300, null]);
const slow = inSet("Slow", [1, 2, 3]);
const deep = inSet("Deep", [1, 2, 3, null]);
const products = [...thin, ...slow, ...deep];
const volume = { ...sold(thin, [1, null, 0, null]), ...sold(slow, [4, 5, 0]), ...sold(deep, [4, 5, 1, null]) };
const depthOf = (name: string, metrics: Record<number, ProductVolumeMetrics> = volume) =>
  setDepthOf(buildSetDepths(products, metrics), { name, code: name.slice(0, 3).toUpperCase() });

it("marks a set with few priced products or few sales, and says why", () => {
  expect(depthOf("XY")).toEqual({
    priced: 2,
    tracked: 4,
    thinReason: "Only 2 products have a current price and 1 unit sold in 30 days",
  });
  expect(depthOf("Slow")?.thinReason).toBe("Only 9 units sold in 30 days");
  expect(depthOf("Deep")).toEqual({ priced: 3, tracked: 4, thinReason: null });
});

it("does not take unread sales for none", () => {
  expect(depthOf("Slow", {})?.thinReason).toBeNull();
  expect(depthOf("XY", {})?.thinReason).toBe("Only 2 products have a current price");
});

it("knows nothing about a set that is not in the catalogue", () => {
  expect(depthOf("Other")).toBeUndefined();
});

it("gives no number of units sold while part of it is unknown", () => {
  // Four days without a scrape: a row for every product, and no figure in any.
  const unread = sold(products, products.map(() => null));
  for (const name of ["Slow", "Deep"]) expect(depthOf(name, unread)?.thinReason).toBeNull();
  expect(depthOf("XY", unread)?.thinReason).toBe("Only 2 products have a current price");
  // One priced product with a hole in its sales beside a small number.
  expect(depthOf("Slow", { ...volume, ...sold(slow, [4, null, 0]) })?.thinReason).toBeNull();
  expect(depthOf("Slow", sold(slow.slice(0, 2), [4, 1]))?.thinReason).toBeNull();
  // Nothing priced and nothing known.
  const [dead] = buildSetDepths(inSet("Dead", [null]), volume).values();
  expect(dead.thinReason).toBe("Only 0 products have a current price");
});
