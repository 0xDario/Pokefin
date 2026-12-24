import { buildSkuListCsv, marketProductName, toMarketProducts } from "../marketProducts";
import { parseCsv } from "../../lib/csv";
import type { Product } from "../../components/ProductPrices/types";
import { marketProduct } from "../testing/catalogue";

const PRODUCT: Product = {
  id: 1,
  usd_price: 10,
  url: "https://example.com",
  last_updated: "2026-09-25T04:00:00",
  image_url: "https://example.com/1.jpg",
  sku: "SKU-1",
  sets: { id: 7, name: "Set", code: "S7", release_date: "2026-01-01" },
  product_types: { id: 3, name: "booster_box", label: "Booster Box" },
};

it("sends the browser only what the page reads", () => {
  expect(toMarketProducts([PRODUCT])).toEqual([
    {
      id: 1,
      sku: "SKU-1",
      usd_price: 10,
      variant: null,
      sets: { name: "Set", code: "S7", era_number: null, release_date: "2026-01-01", generations: null },
      product_types: { name: "booster_box", label: "Booster Box" },
    },
  ]);
});

it("keeps products without a sku, a price, a set or a type label", () => {
  const products = toMarketProducts([
    { ...PRODUCT, sku: undefined, usd_price: null, sets: null, product_types: { id: 3, name: "booster_box" } },
    { ...PRODUCT, sku: "", product_types: null },
  ]);
  expect(products[0]).toMatchObject({ sku: null, usd_price: null, sets: null, product_types: { label: "booster_box" } });
  expect(products[1]).toMatchObject({ sku: null, product_types: null });
});

it("names a product by set, type and variant", () => {
  expect(marketProductName(marketProduct(1, "PAR", "etb", 1, "Roaring Moon"))).toBe(
    "Paradox Rift Elite Trainer Box (Roaring Moon)"
  );
  expect(marketProductName(marketProduct(1, "PRE", "miscellaneous", 1, "Surprise Box"))).toBe(
    "Prismatic Evolutions Surprise Box"
  );
});

it("lists the catalogue with skus as a CSV, newest set first", () => {
  const csv = buildSkuListCsv(
    [
      marketProduct(1, "XY", "booster_box"),
      { ...marketProduct(2, "DRI", "etb", 1, 'A "quoted", name') },
      { ...marketProduct(3, "DRI", "booster_box"), sku: null },
    ],
    "https://shop.example"
  );
  expect(csv.startsWith("\uFEFFSKU,Product,")).toBe(true);
  expect(parseCsv(csv).slice(1)).toEqual([
    ["PF-2", 'Destined Rivals Elite Trainer Box (A "quoted", name)', "Destined Rivals", "DRI", "Elite Trainer Box", 'A "quoted", name', "2025-05-30", "https://shop.example/product/2"],
    ["PF-1", "XY Booster Box", "XY", "XY", "Booster Box", "", "2014-02-05", "https://shop.example/product/1"],
  ]);
});
