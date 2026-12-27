import { useMemo, useSyncExternalStore } from "react";
import type { Product } from "../components/ProductPrices/types";

/**
 * Newer prices than the server gave the page, for a tab that is older than the
 * release that is live now: it cannot take the server's pages any more without
 * starting afresh (FreshFigures.tsx). null in every other tab.
 */
let newest: Product[] | null = null;
const listeners = new Set<() => void>();

export function showNewestProducts(products: Product[] | null): void {
  newest = products;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useNewestProducts = (): Product[] | null =>
  useSyncExternalStore(subscribe, () => newest, () => null);

/** `products` with the newer prices and returns, if there are any. Which products they are stays. */
export function useWithNewestPrices(products: Product[]): Product[] {
  const newer = useNewestProducts();
  return useMemo(() => {
    if (newer === null) return products;
    const byId = new Map(newer.map((product) => [product.id, product]));
    return products.map((product) => {
      const now = byId.get(product.id);
      if (!now) return product;
      const { usd_price, price_recorded_at, last_updated, returns } = now;
      return { ...product, usd_price, price_recorded_at, last_updated, returns };
    });
  }, [products, newer]);
}
