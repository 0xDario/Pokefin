import type { Product, ProductVolumeMetrics } from "../components/ProductPrices/types";
import { hasCurrentPrice } from "../lib/priceGuard";

/** A set's averages say little with fewer priced products than this. */
export const MIN_PRICED_PRODUCTS = 3;
/** Nor when all its products together sold fewer units than this in 30 days. */
export const MIN_UNITS_SOLD_30D = 10;

/** How much data stands behind a set's figures. */
export interface SetDepth {
  /** Products with a current price, the ones the return averages use. */
  priced: number;
  tracked: number;
  /** Why the set counts as "Thin data". Null when it does not. */
  thinReason: string | null;
}

function setKey(name: string | null | undefined, code: string | null | undefined): string {
  return `${code || "unknown"}:${name || "Unknown Set"}`;
}

/**
 * Depth by set, looked up with setDepthOf. A product without a figure in
 * `volume` (which is {} when it could not be read) has unknown sales, not none:
 * few units only count against a set when every priced product has a figure.
 */
export function buildSetDepths(
  products: readonly Product[],
  volume: Readonly<Record<number, ProductVolumeMetrics>>
): Map<string, SetDepth> {
  const totals = new Map<string, { priced: number; tracked: number; sold: Array<number | null> }>();
  for (const product of products) {
    if (!product.sets) continue;
    const key = setKey(product.sets.name, product.sets.code);
    const total = totals.get(key) ?? { priced: 0, tracked: 0, sold: [] };
    total.tracked += 1;
    const priced = hasCurrentPrice(product);
    if (priced) total.priced += 1;
    const units = volume[product.id]?.units_sold_30d ?? null;
    if (priced || units !== null) total.sold.push(units);
    totals.set(key, total);
  }

  return new Map(
    Array.from(totals, ([key, { priced, tracked, sold }]) => {
      const isSold = (units: number | null): units is number => units !== null;
      const units = sold.length > 0 && sold.every(isSold) ? sold.reduce((sum, n) => sum + n, 0) : null;
      const reasons: string[] = [];
      if (priced < MIN_PRICED_PRODUCTS) {
        reasons.push(`${priced} ${priced === 1 ? "product has" : "products have"} a current price`);
      }
      if (units !== null && units < MIN_UNITS_SOLD_30D) {
        reasons.push(`${units} ${units === 1 ? "unit" : "units"} sold in 30 days`);
      }
      return [
        key,
        { priced, tracked, thinReason: reasons.length > 0 ? `Only ${reasons.join(" and ")}` : null },
      ];
    })
  );
}

export function setDepthOf(
  depths: ReadonlyMap<string, SetDepth>,
  set: { name: string; code: string }
): SetDepth | undefined {
  return depths.get(setKey(set.name, set.code));
}
