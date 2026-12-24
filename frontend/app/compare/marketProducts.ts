import type { Product } from "../components/ProductPrices/types";
import type { SearchableProduct } from "../lib/productSearch";

/** A catalogue product with the fields Seller Tools reads. */
export type MarketProduct = SearchableProduct & {
  sku: string | null;
  /** null: no current market price. */
  usd_price: number | null;
};

/**
 * The catalogue without the fields this page never reads: page.tsx sends it to
 * the browser inside the HTML.
 */
export function toMarketProducts(products: readonly Product[]): MarketProduct[] {
  return products.map(({ id, sku, usd_price, variant, sets, product_types }) => ({
    id,
    sku: sku || null,
    usd_price: typeof usd_price === "number" ? usd_price : null,
    variant: variant ?? null,
    sets: sets
      ? {
          name: sets.name,
          code: sets.code,
          era_number: sets.era_number ?? null,
          release_date: sets.release_date,
          generations: sets.generations ? { name: sets.generations.name } : null,
        }
      : null,
    product_types: product_types
      ? { name: product_types.name, label: product_types.label ?? product_types.name }
      : null,
  }));
}

/** "Paradox Rift Elite Trainer Box (Roaring Moon)". */
export function marketProductName(product: MarketProduct): string {
  const { sets, product_types: type, variant } = product;
  const setName = sets?.name ?? "Unknown set";
  // "Miscellaneous" says nothing; the variant ("Surprise Box") does.
  if (type?.name === "miscellaneous" && variant) return `${setName} ${variant}`;
  return `${setName} ${type?.label ?? type?.name ?? "product"}${variant ? ` (${variant})` : ""}`;
}

function csvField(value: string | null | undefined): string {
  const text = value ?? "";
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * The catalogue as a CSV, so a seller can copy our SKUs into their store. Starts
 * with a byte order mark: without it Excel misreads accents.
 */
export function buildSkuListCsv(products: readonly MarketProduct[], siteUrl: string): string {
  const rows = products
    .filter((product) => product.sku)
    .sort(
      (a, b) =>
        (b.sets?.release_date ?? "").localeCompare(a.sets?.release_date ?? "") ||
        marketProductName(a).localeCompare(marketProductName(b), "en")
    )
    .map((product) => [
      product.sku,
      marketProductName(product),
      product.sets?.name,
      product.sets?.code,
      product.product_types?.label,
      product.variant,
      product.sets?.release_date,
      `${siteUrl}/product/${product.id}`,
    ]);
  const header = ["SKU", "Product", "Set", "Set code", "Product type", "Variant", "Release date", "Page"];
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n")}\r\n`;
}
