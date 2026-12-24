"use client";

import { useEffect, useState, useCallback } from "react";
import { fetchMarketProductsClient } from "../../../lib/clientMarketData";
import { logCaughtError } from "../../../lib/logger";
import { BoosterPackPrice, SetOption } from "../types";
import { buildBoosterPackData, type BoosterPackData } from "../boosterPackData";

export { compareSetsNewestFirst } from "../boosterPackData";

/**
 * Booster-pack prices for the NAV calculator. Pass `initialData` when the
 * page built it on the server (box-calculator/page.tsx); the hook then makes
 * no request. Absent or empty, it falls back to the browser fetch.
 */
export function useBoosterPackPrices(initialData?: BoosterPackData) {
  // Gate on content, like useProductData: an empty result means the server
  // had nothing (the stub build, or the summaries failed).
  const hasInitial = initialData !== undefined && initialData.sets.length > 0;
  const [boosterPackPrices, setBoosterPackPrices] = useState<BoosterPackPrice[]>(
    () => (hasInitial && initialData ? initialData.prices : [])
  );
  const [sets, setSets] = useState<SetOption[]>(() =>
    hasInitial && initialData ? initialData.sets : []
  );
  const [loading, setLoading] = useState(!hasInitial);

  useEffect(() => {
    if (hasInitial) return;

    let cancelled = false;

    async function fetchData() {
      try {
        // Guarded summaries, not products.usd_price: a pack whose upstream
        // history stopped updating must not keep valuing a box.
        const products = await fetchMarketProductsClient();
        if (cancelled) return;
        const data = buildBoosterPackData(products);
        setBoosterPackPrices(data.prices);
        setSets(data.sets);
      } catch (error) {
        logCaughtError("booster_pack_prices_failed", error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    fetchData();

    return () => {
      cancelled = true;
    };
  }, [hasInitial]);

  // The standard (non-variant) booster pack price for a set, falling back to
  // the cheapest variant only when the set genuinely has no standard pack.
  // A standard pack that exists but has no current price returns null: a
  // recipe names only the set, so substituting a variant's price would value
  // ordinary packs off a different SKU without saying so.
  const getPackPrice = useCallback(
    (setId: number): number | null => {
      const matches = boosterPackPrices.filter((p) => p.setId === setId);
      if (matches.length === 0) return null;

      const standard = matches.find((p) => !p.variant);
      if (standard) return standard.usdPrice;

      const priced = matches.filter(
        (p): p is typeof p & { usdPrice: number } => p.usdPrice !== null
      );
      if (priced.length === 0) return null;

      return priced.reduce(
        (min, p) => (p.usdPrice < min ? p.usdPrice : min),
        priced[0].usdPrice
      );
    },
    [boosterPackPrices]
  );

  return { boosterPackPrices, sets, loading, getPackPrice };
}
