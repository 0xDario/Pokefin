import {
  ChartTimeframe,
  Product,
  SortBy,
  SortDirection,
  VolumeMetricsSummary,
} from "../types";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import { compareSortValues } from "../../../lib/sorting";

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

  // Pokemon Center / PKC exclusive ETB
  if (
    (productTypeName.includes("elite trainer box") ||
      productTypeLabel.includes("elite trainer box")) &&
    (variant.includes("pokemon center") ||
      variant.includes("pkc") ||
      variant.includes("exclusive"))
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

/**
 * Sort products based on sort key and direction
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
  if (sortKey === "release_date") {
    // Decorate once, then sort: new Date() and getProductSortOrder() run once
    // per product instead of twice per comparison (F016).
    const decorated = products.map((product) => ({
      product,
      releaseMs: new Date(product.sets?.release_date ?? 0).getTime(),
      order: getProductSortOrder(product),
    }));
    decorated.sort((a, b) => {
      // Sort by release date
      if (a.releaseMs !== b.releaseMs) {
        return sortDirection === "asc"
          ? a.releaseMs - b.releaseMs
          : b.releaseMs - a.releaseMs;
      }
      // If same release date, use product type order as secondary sort
      return a.order - b.order;
    });
    return decorated.map((entry) => entry.product);
  }

  return [...products].sort((a, b) => {
    if (sortKey === "change") {
      // A product without a return sorts last in either direction.
      return compareSortValues(
        a.returns?.[timeframe] ?? null,
        b.returns?.[timeframe] ?? null,
        sortDirection
      );
    }
    if (sortKey === "price") {
      // Unknown prices sort last in either direction, matching HoldingsTable.
      // Coercing them to 0 would file every stale and never-priced product in
      // among the genuinely cheap ones at the top of an ascending sort.
      const hasA = hasCurrentPrice(a);
      const hasB = hasCurrentPrice(b);
      if (!hasA && !hasB) return 0;
      if (!hasA) return 1;
      if (!hasB) return -1;
      const priceA = a.usd_price as number;
      const priceB = b.usd_price as number;
      return sortDirection === "asc" ? priceA - priceB : priceB - priceA;
    } else if (sortKey === "volume") {
      // Trailing 30-day units sold. Unknown volume (metrics not loaded, or
      // withheld by the staleness guards) sorts last in either direction, same
      // reasoning as price: null is "we don't know", not "zero sales".
      const volA = volumeMetrics[a.id]?.units_sold_30d ?? null;
      const volB = volumeMetrics[b.id]?.units_sold_30d ?? null;
      if (volA === null && volB === null) {
        return getProductSortOrder(a) - getProductSortOrder(b);
      }
      if (volA === null) return 1;
      if (volB === null) return -1;
      if (volA !== volB) {
        return sortDirection === "asc" ? volA - volB : volB - volA;
      }
      return getProductSortOrder(a) - getProductSortOrder(b);
    }

    return 0;
  });
}
