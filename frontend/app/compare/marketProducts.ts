import type { Product } from "../components/ProductPrices/types";

/** The market fields the Seller Tools tables read, per sku. */
export type MarketProduct = {
  sku: string;
  marketPriceUsd: number | null;
  setName?: string | null;
  releaseDate?: string | null;
  productType?: string | null;
  lastUpdated?: string | null;
};

/**
 * sku to market fields. Built on the server for the initial render
 * (page.tsx) and in the browser only when the server could not supply it.
 * Products without a sku cannot be matched to a Shopify row and are skipped.
 * Sending this map instead of the catalog keeps the RSC payload to the five
 * fields the tables use.
 */
export function buildMarketProductMap(
  products: Product[]
): Record<string, MarketProduct> {
  const map: Record<string, MarketProduct> = {};
  for (const item of products) {
    if (!item.sku) continue;
    const setInfo = item.sets;
    const typeInfo = item.product_types;
    map[item.sku] = {
      sku: item.sku,
      marketPriceUsd: typeof item.usd_price === "number" ? item.usd_price : null,
      setName: setInfo?.name ?? null,
      releaseDate: setInfo?.release_date ?? null,
      productType: typeInfo?.label ?? typeInfo?.name ?? null,
      lastUpdated: item.last_updated ?? null,
    };
  }
  return map;
}
