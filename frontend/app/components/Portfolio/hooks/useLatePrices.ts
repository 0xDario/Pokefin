"use client";

import { useEffect, useEffectEvent } from "react";
import { loadPrices } from "../../../lib/portfolio";
import type { ProductSearchResult } from "../types";

/** The pauses before each attempt; the last one repeats. The first also gives a slow answer time to arrive. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 60_000];

/**
 * Asks again for prices that did not load, and hands over the products once
 * their prices are there. `products` must be the same array on every render.
 */
export function useLatePrices(
  products: readonly ProductSearchResult[],
  onArrive: (priced: ProductSearchResult[]) => void
) {
  const arrive = useEffectEvent(onArrive);
  useEffect(() => {
    if (!products.some(({ price_unavailable }) => price_unavailable)) return;
    let isOver = false;
    let timer: ReturnType<typeof setTimeout>;
    const askAgain = (attempt: number) => {
      timer = setTimeout(async () => {
        const priced = await loadPrices([...products]).catch(() => null);
        if (isOver) return;
        if (priced?.every(({ price_unavailable }) => !price_unavailable)) arrive(priced);
        else askAgain(Math.min(attempt + 1, RETRY_DELAYS_MS.length - 1));
      }, RETRY_DELAYS_MS[attempt]);
    };
    askAgain(0);
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [products]);
}
