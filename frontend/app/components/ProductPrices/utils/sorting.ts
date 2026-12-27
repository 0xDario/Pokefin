import {
  ChartTimeframe,
  Product,
  SortBy,
  SortDirection,
  VolumeMetricsSummary,
} from "../types";
import { releaseDateUtcMs } from "../../../lib/marketMath";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import { compareSortValues, type SortValue } from "../../../lib/sorting";

function normalize(value?: string | null): string {
  return (value || "").toLowerCase().replace(/[_-]/g, " ");
}

/**
 * Determine product sort order within a set based on product type
 *
 * @param product - Product to evaluate
 * @returns Sort order number (lower = higher priority)
 */
export function getProductSortOrder(product: Product): number {
  const productTypeName = normalize(product.product_types?.name);
  const productTypeLabel = normalize(product.product_types?.label);
  const variant = normalize(product.variant);

  // Booster Box - highest priority
  if (
    productTypeName.includes("booster box") ||
    productTypeLabel.includes("booster box")
  ) {
    return 1;
  }

  // Pokemon Center / PKC exclusive ETB: a type of its own, or a variant
  if (
    (productTypeName.includes("elite trainer box") ||
      productTypeLabel.includes("elite trainer box")) &&
    /pokemon center|pkc|exclusive/.test(`${productTypeLabel} ${variant}`)
  ) {
    return 2;
  }

  // Standard ETB (Elite Trainer Box)
  if (
    productTypeName.includes("elite trainer box") ||
    productTypeLabel.includes("elite trainer box")
  ) {
    return 3;
  }

  // Booster Bundle
  if (
    productTypeName.includes("booster bundle") ||
    productTypeLabel.includes("booster bundle")
  ) {
    return 4;
  }

  // Collections
  if (
    productTypeName.includes("collection") ||
    productTypeLabel.includes("collection")
  ) {
    return 5;
  }

  // Box sets
  if (
    productTypeName.includes("box set") ||
    productTypeName.includes("box sets") ||
    productTypeLabel.includes("box set") ||
    productTypeLabel.includes("box sets")
  ) {
    return 6;
  }

  // Booster Pack should be near the end
  if (
    productTypeName.includes("booster pack") ||
    productTypeName.includes("sleeved booster") ||
    productTypeLabel.includes("booster pack") ||
    productTypeLabel.includes("sleeved booster")
  ) {
    return 999;
  }

  // Other products go before booster packs
  return 700;
}

// Not localeCompare: the server and the browser can have different languages,
// and have to arrive at the same order.
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const typeOf = (product: Product) => product.product_types?.label || product.product_types?.name || "";

/**
 * Sort products based on sort key and direction. What is not known (a price, a
 * return, a release date) goes last in either direction. Equal products are in
 * a fixed order: newest set first, then set name, product type, variant and id.
 * The catalogue itself comes in the order of the last scrape.
 *
 * @param products - Array of products to sort
 * @param sortKey - Sort by release_date, price, change or volume
 * @param sortDirection - Sort direction (asc or desc)
 * @param volumeMetrics - Sales-volume metrics keyed by product_id; required
 *   for a meaningful "volume" sort (units sold over the trailing 30 days)
 * @param timeframe - The range a "change" sort compares: the one on the cards
 * @returns Sorted array of products
 */
export function sortProducts(
  products: Product[],
  sortKey: SortBy,
  sortDirection: SortDirection,
  volumeMetrics: Record<number, VolumeMetricsSummary> = {},
  timeframe: ChartTimeframe = "7D"
): Product[] {
  const valueOf = (product: Product): SortValue => {
    switch (sortKey) {
      case "price":
        return hasCurrentPrice(product) ? product.usd_price : null;
      case "change":
        return product.returns?.[timeframe] ?? null;
      case "volume":
        return volumeMetrics[product.id]?.units_sold_30d ?? null;
      case "release_date":
        return releaseDateUtcMs(product.sets?.release_date);
    }
  };

  // Decorate once, then sort: dates and type names are read once per product
  // instead of twice per comparison (F016).
  return products
    .map((product) => ({
      product,
      value: valueOf(product),
      releaseMs: releaseDateUtcMs(product.sets?.release_date),
      typeOrder: getProductSortOrder(product),
    }))
    .sort(
      (a, b) =>
        compareSortValues(a.value, b.value, sortDirection) ||
        compareSortValues(a.releaseMs, b.releaseMs, "desc") ||
        compareText(a.product.sets?.name ?? "", b.product.sets?.name ?? "") ||
        a.typeOrder - b.typeOrder ||
        compareText(typeOf(a.product), typeOf(b.product)) ||
        compareText(a.product.variant ?? "", b.product.variant ?? "") ||
        a.product.id - b.product.id
    )
    .map((entry) => entry.product);
}
