import { buildMarketProductMap } from "../marketProducts";
import type { Product } from "../../components/ProductPrices/types";

const PRODUCT: Product = {
  id: 1,
  usd_price: 10,
  url: "",
  last_updated: "2026-09-25T04:00:00",
  sku: "SKU-1",
  sets: { id: 7, name: "Set", code: "S7", release_date: "2026-01-01" },
  product_types: { id: 3, name: "booster_box", label: "Booster Box" },
};

it("maps the fields the tables read", () => {
  expect(buildMarketProductMap([PRODUCT])).toEqual({
    "SKU-1": {
      sku: "SKU-1",
      marketPriceUsd: 10,
      setName: "Set",
      releaseDate: "2026-01-01",
      productType: "Booster Box",
      lastUpdated: "2026-09-25T04:00:00",
    },
  });
});

it("skips products without a sku, and keeps unpriced ones without a price", () => {
  const map = buildMarketProductMap([
    { ...PRODUCT, sku: null },
    { ...PRODUCT, sku: undefined },
    { ...PRODUCT, sku: "SKU-2", usd_price: null, sets: null, product_types: { id: 3, name: "booster_box" } },
    { ...PRODUCT, sku: "SKU-3", product_types: null },
  ]);
  expect(Object.keys(map)).toEqual(["SKU-2", "SKU-3"]);
  expect(map["SKU-2"]).toMatchObject({
    marketPriceUsd: null,
    setName: null,
    releaseDate: null,
    productType: "booster_box",
  });
  expect(map["SKU-3"].productType).toBeNull();
});
