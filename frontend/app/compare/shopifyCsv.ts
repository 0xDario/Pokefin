import { parseCsv } from "../lib/csv";

/** One Shopify variant from a products_export.csv, keyed by Variant SKU. */
export type ShopifyProduct = {
  sku: string;
  title: string;
  handle?: string;
  shopifyPrice: number | null;
  shopifyCost: number | null;
};

function parseNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Shopify's product export to sku -> product. Needs the "Variant SKU" and
 * "Variant Price" columns; "Title", "Cost per item" and "Handle" are optional.
 * Rows without a sku or a numeric price are skipped. A repeated sku keeps the
 * last row. The error strings are shown to the user as written.
 */
export function parseShopifyCsv(text: string): {
  products: Record<string, ShopifyProduct>;
  error?: string;
} {
  const rows = parseCsv(text);
  if (!rows.length) {
    return { products: {}, error: "CSV file is empty." };
  }

  const headers = rows[0].map((header) => header.trim());
  const headerIndex = new Map<string, number>();
  headers.forEach((header, index) => {
    headerIndex.set(header, index);
  });

  const skuIndex = headerIndex.get("Variant SKU");
  const titleIndex = headerIndex.get("Title");
  const priceIndex = headerIndex.get("Variant Price");
  const costIndex = headerIndex.get("Cost per item");
  const handleIndex = headerIndex.get("Handle");

  if (skuIndex === undefined || priceIndex === undefined) {
    return {
      products: {},
      error:
        "Missing required columns. Ensure the CSV includes Variant SKU and Variant Price.",
    };
  }

  const products: Record<string, ShopifyProduct> = {};

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const sku = row[skuIndex]?.trim();
    if (!sku) continue;

    const title = titleIndex !== undefined ? row[titleIndex]?.trim() : "";
    const price = parseNumber(row[priceIndex]);
    const cost = costIndex !== undefined ? parseNumber(row[costIndex]) : null;
    const handle = handleIndex !== undefined ? row[handleIndex]?.trim() : "";

    if (price === null) continue;

    products[sku] = {
      sku,
      title: title || sku,
      handle: handle || undefined,
      shopifyPrice: price,
      shopifyCost: cost,
    };
  }

  return { products };
}
