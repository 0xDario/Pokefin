"use client";

import { useEffect, useMemo, useState, useCallback } from "react";
import { fetchMarketProductsClient } from "../../../lib/clientMarketData";
import { logCaughtError } from "../../../lib/logger";
import { useNewestProducts } from "../../../lib/newestProducts";
import { buildBoosterPackData, type BoosterPackData } from "../boosterPackData";

export { compareSetsNewestFirst } from "../boosterPackData";

const NO_DATA: BoosterPackData = { prices: [], sets: [], untracked: [] };

/**
 * Booster-pack prices for the NAV calculator. Pass `initialData` when the
 * page built it on the server (box-calculator/page.tsx); the hook then makes
 * no request. Absent or empty, it falls back to the browser fetch.
 */
export function useBoosterPackPrices(initialData?: BoosterPackData) {
  // Gate on content, like useProductData: an empty result means the server
  // had nothing (the stub build, or the summaries failed). When that is a newer
  // page for one that had prices, those stay.
  const given = initialData && initialData.sets.length > 0 ? initialData : null;
  const [serverData, setServerData] = useState(given);
  if (given !== null && given !== serverData) setServerData(given);
  const newest = useNewestProducts();
  const newestData = useMemo(() => (newest ? buildBoosterPackData(newest) : null), [newest]);
  const [fetched, setFetched] = useState<BoosterPackData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const missing = serverData === null && fetched === null;

  useEffect(() => {
    if (!missing) return;
    let cancelled = false;
    // Guarded summaries, not products.usd_price: a pack whose upstream
    // history stopped updating must not keep valuing a box.
    fetchMarketProductsClient().then(
      (products) => {
        if (cancelled) return;
        const data = buildBoosterPackData(products);
        if (data.sets.length > 0) setFetched(data);
        else setFailed(true);
      },
      (error: unknown) => {
        logCaughtError("booster_pack_prices_failed", error);
        if (!cancelled) setFailed(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [missing, attempt]);

  const reload = useCallback(() => {
    setFailed(false);
    setAttempt((count) => count + 1);
  }, []);

  const { prices, sets, untracked } = newestData ?? serverData ?? fetched ?? NO_DATA;

  // The standard (non-variant) booster pack price for a set, falling back to
  // the cheapest variant only when the set genuinely has no standard pack.
  // A standard pack that exists but has no current price returns null: a
  // recipe names only the set, so substituting a variant's price would value
  // ordinary packs off a different SKU without saying so.
  const getPackPrice = useCallback(
    (setId: number): number | null => {
      const matches = prices.filter((p) => p.setId === setId);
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
    [prices]
  );

  return {
    boosterPackPrices: prices,
    sets,
    untracked,
    /** No prices yet, and none have failed to load. */
    loading: missing && !failed,
    error: missing && failed,
    reload,
    getPackPrice,
  };
}
