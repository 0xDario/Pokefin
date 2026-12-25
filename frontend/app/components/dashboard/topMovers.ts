import type { Product } from "../ProductPrices/types";

/** The change a mover card prints: one decimal, so 0.04% is no move at all. */
export function getShownChange(product: Product): number | null {
  const change = product.returns?.["7D"];
  if (change === null || change === undefined || !Number.isFinite(change)) return null;
  return Math.round(change * 10) / 10;
}

// Booster packs are low-value items where a big % swing on a $5-10 pack
// isn't meaningful, so they are left out of Top Movers.
function isBoosterPack(product: Product): boolean {
  const type = product.product_types?.label || product.product_types?.name || "";
  return type.toLowerCase().replace(/_/g, " ").includes("booster pack");
}

/**
 * The products with the biggest 7-day gains and losses, biggest first. A gainer
 * went up and a loser went down, so no product is in both lists, also when only
 * a few have a 7-day change.
 */
export function getTopMovers(
  products: Product[],
  count = 3
): { gainers: Product[]; losers: Product[] } {
  const change = (product: Product) => product.returns?.["7D"] ?? 0;
  const candidates = products.filter((product) => !isBoosterPack(product));
  return {
    gainers: candidates
      .filter((product) => (getShownChange(product) ?? 0) > 0)
      .sort((a, b) => change(b) - change(a))
      .slice(0, count),
    losers: candidates
      .filter((product) => (getShownChange(product) ?? 0) < 0)
      .sort((a, b) => change(a) - change(b))
      .slice(0, count),
  };
}
