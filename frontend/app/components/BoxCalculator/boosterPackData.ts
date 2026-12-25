import type { Product } from "../ProductPrices/types";
import type { BoosterPackPrice, SetOption } from "./types";

export type BoosterPackData = {
  prices: BoosterPackPrice[];
  sets: SetOption[];
  /** Sets we track products of, but no booster pack, by name. They cannot be valued. */
  untracked: { id: number; name: string }[];
};

/**
 * Newest release first; sets with no release date last; ties by name.
 * Compares the YYYY-MM-DD strings directly: new Date("") is NaN, and a
 * comparator that returns NaN makes the order engine-dependent (review F117).
 */
export function compareSetsNewestFirst(a: SetOption, b: SetOption): number {
  const aDate = a.releaseDate || "";
  const bDate = b.releaseDate || "";
  if (aDate !== bDate) {
    if (!aDate) return 1;
    if (!bDate) return -1;
    return bDate.localeCompare(aDate);
  }
  return a.name.localeCompare(b.name);
}

/**
 * Booster-pack prices and the selectable sets, from guarded market summaries.
 * Pure, so the server page can build it once per cache refresh and send only
 * this (about 60 packs and 60 sets) instead of the whole catalog.
 */
export function buildBoosterPackData(products: Product[]): BoosterPackData {
  const prices: BoosterPackPrice[] = [];
  const setMap = new Map<number, SetOption>();
  const setNames = new Map<number, string>();

  for (const item of products) {
    const set = item.sets;
    if (!set?.id) continue;
    setNames.set(set.id, set.name);
    if (item.product_types?.name !== "booster_pack") continue;

    // The set stays selectable even with no current price: the picker and the
    // pack rows already render a "No price" state, and dropping the set would
    // make it vanish with no explanation. Only the price is withheld.
    if (!setMap.has(set.id)) {
      setMap.set(set.id, {
        id: set.id,
        name: set.name,
        code: set.code,
        releaseDate: set.release_date,
      });
    }

    // Unpriced packs are listed with a null price rather than dropped, so
    // getPackPrice can tell "this set has no standard pack" from "the standard
    // pack exists but cannot be priced" and never substitutes a variant's SKU.
    prices.push({
      setId: set.id,
      setName: set.name,
      usdPrice: item.usd_price,
      variant: item.variant ?? null,
    });
  }

  return {
    prices,
    sets: Array.from(setMap.values()).sort(compareSetsNewestFirst),
    untracked: Array.from(setNames, ([id, name]) => ({ id, name }))
      .filter(({ id }) => !setMap.has(id))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
