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

// By product_types.name, which is fixed. The label is only wording, and a new
// one must not move a type to another place in its set.
const TYPE_ORDER: Record<string, number> = {
  booster_box: 1,
  pokemon_center_etb: 2,
  etb: 3,
  booster_bundle: 4,
  // near the end
  booster_pack: 999,
  sleeved_booster_pack: 999,
};

/**
 * Determine product sort order within a set based on product type
 *
 * @param product - Product to evaluate
 * @returns Sort order number (lower = higher priority)
 */
export function getProductSortOrder(product: Product): number {
  const type = product.product_types?.name ?? "";
  // A Pokemon Center ETB is a type of its own, or a variant of the ETB.
  if (type === "etb" && /pokemon[ _-]center|pkc|exclusive/i.test(product.variant ?? "")) {
    return TYPE_ORDER.pokemon_center_etb;
  }
  // Other products go after the collections and before the booster packs.
  return TYPE_ORDER[type] ?? (type.includes("collection") ? 5 : type.includes("box_set") ? 6 : 700);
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
