"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchMarketProductsClient, fetchProductHistoryClient } from "../../../lib/clientMarketData";
import { getDaysForTimeframe } from "../../../lib/marketData";
import { logCaughtError } from "../../../lib/logger";
import { useWithNewestPrices } from "../../../lib/newestProducts";
import { isReloadNeeded } from "../../../lib/scriptNotLoaded";
import { Product, PriceHistoryEntry, ChartTimeframe } from "../types";
import { createHistoryLoadingStore } from "./historyLoadingStore";

type UseProductDataOptions = {
  initialProducts?: Product[];
};

// Module-level so an omitted `initialProducts` does not hand the products
// effect a brand new `[]` identity on every render.
const EMPTY_PRODUCTS: Product[] = [];
const EMPTY_HISTORY: PriceHistoryEntry[] = [];

function sameProductList(a: Product[], b: Product[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function useProductData(options: UseProductDataOptions = {}) {
  const initialProducts = options.initialProducts ?? EMPTY_PRODUCTS;
  const [priceHistory, setPriceHistory] = useState<Record<number, PriceHistoryEntry[]>>({});
  // How many days each of those histories was loaded for. Set together with it,
  // so no render sees a history with the days of another one.
  const [historyDays, setHistoryDays] = useState<Record<number, number>>({});
  const [fetchedProducts, setFetchedProducts] = useState<Product[] | null>(null);
  const [fetchingProducts, setFetchingProducts] = useState(
    initialProducts.length === 0
  );
  // Stable for the hook's lifetime (lazy useState initialiser). Loading flags
  // live here, outside React state, so a card starting or finishing its load
  // does not re-render the component that owns this hook (F070).
  const [historyLoadingStore] = useState(createHistoryLoadingStore);

  // Callers frequently build `initialProducts` inline (an `initialProducts = []`
  // prop default, a `.filter(...)` in a parent render), which changes the array
  // identity on every render. Latch it so it only advances when the *contents*
  // change: that keeps `products` referentially stable for downstream memos and
  // stops the products effect below from re-running (and re-fetching) forever.
  // This is the documented "adjust state during render" pattern — React throws
  // away the in-progress render and retries immediately, without a commit.
  // Never back to an empty list: a newer page that had to be rendered without
  // the catalogue must not take away what the visitor is looking at.
  const newestProducts = useWithNewestPrices(
    initialProducts.length > 0 ? initialProducts : fetchedProducts ?? EMPTY_PRODUCTS
  );
  const [{ list: products, edition }, setStableProducts] =
    useState({ list: newestProducts, edition: 0 });
  if (newestProducts.length > 0 && !sameProductList(products, newestProducts)) {
    setStableProducts({ list: newestProducts, edition: edition + 1 });
  }

  const hasProducts = products.length > 0;
  const loading = hasProducts ? false : fetchingProducts;

  // `ensureHistoryLoaded` reads these refs instead of state so it stays
  // referentially stable for as long as the products do. Consumers (MarketView,
  // ProductCard, RecentlyReleased) put it in effect dependency arrays; every
  // identity change re-fires those effects and kicks off another fetch, which
  // previously produced an unbounded loop. With newer products (`edition`) that
  // is what has to happen: the histories on screen, and the others when they
  // come into sight, are loaded again, or a chart would end on another price
  // than its card shows. Until then the old ones stay, so that nothing jumps.
  const priceHistoryRef = useRef<Record<number, PriceHistoryEntry[]>>({});
  // Widest timeframe (in days) already fetched per product. A product is
  // recorded here even when its history came back EMPTY, which is what stops
  // zero-history products from refetching forever.
  const historyRangesRef = useRef<Record<number, number>>({});
  /** The `edition` of the products that each of them was loaded for. */
  const historyEditionsRef = useRef(new Map<number, number>());
  // The timeframe (in days) asked for last, per product: the one on screen.
  // Only what happens to that one is a failure or the end of one. An answer for
  // a timeframe the visitor has left can come at any time after it.
  const wantedDaysRef = useRef(new Map<number, number>());
  const inFlightRef = useRef(new Map<string, Promise<PriceHistoryEntry[]>>());

  useEffect(() => {
    if (hasProducts) {
      return;
    }

    let cancelled = false;

    async function fetchProducts() {
      setFetchingProducts(true);
      try {
        const nextProducts = await fetchMarketProductsClient();
        if (!cancelled) {
          setFetchedProducts(nextProducts);
        }
      } catch (error) {
        logCaughtError("market_products_load_failed", error);
      } finally {
        if (!cancelled) {
          setFetchingProducts(false);
        }
      }
    }

    fetchProducts();

    return () => {
      cancelled = true;
    };
  }, [hasProducts]);

  const ensureHistoryLoaded = useCallback(
    async (productId: number, timeframe: ChartTimeframe) => {
      const requestedDays = getDaysForTimeframe(timeframe);
      const readLoadedDays = () =>
        (historyEditionsRef.current.get(productId) ?? -1) >= edition
          ? historyRangesRef.current[productId]
          : undefined;
      const loadedDays = readLoadedDays();
      wantedDaysRef.current.set(productId, requestedDays);

      // Keyed off the loaded RANGE, not `history.length > 0`: a product with a
      // legitimately empty history must still count as loaded. A strictly
      // narrower cached range still falls through and refetches.
      if (loadedDays !== undefined && loadedDays >= requestedDays) {
        historyLoadingStore.clearFailure(productId);
        return priceHistoryRef.current[productId] ?? EMPTY_HISTORY;
      }

      // Before the check below: a press on "Load chart again" shows at once, also
      // when this range is already on its way. Not for a range that is on screen
      // and only getting newer.
      if ((historyRangesRef.current[productId] ?? 0) < requestedDays) {
        historyLoadingStore.start(productId);
      }

      // Collapse concurrent requests for the same product+range (React 19
      // StrictMode runs effects twice in development).
      const inFlightKey = `${productId}:${requestedDays}:${edition}`;
      const pending = inFlightRef.current.get(inFlightKey);
      if (pending) {
        return pending;
      }

      const request = (async () => {
        try {
          const history = await fetchProductHistoryClient(productId, timeframe);
          if (requestedDays >= (wantedDaysRef.current.get(productId) ?? 0)) {
            historyLoadingStore.clearFailure(productId);
          }

          // A wider range may have landed while this request was in flight;
          // never clobber it with the narrower result. Nor one that was asked for
          // since the products were renewed with one from before.
          const isSuperseded = (historyEditionsRef.current.get(productId) ?? -1) > edition;
          const currentDays = readLoadedDays();
          if (!isSuperseded && (currentDays === undefined || currentDays < requestedDays)) {
            historyEditionsRef.current.set(productId, edition);
            historyRangesRef.current = {
              ...historyRangesRef.current,
              [productId]: requestedDays,
            };

            const nextHistory = {
              ...priceHistoryRef.current,
              [productId]: history,
            };
            priceHistoryRef.current = nextHistory;
            setPriceHistory(nextHistory);
            setHistoryDays(historyRangesRef.current);
          }

          return history;
        } catch (error) {
          logCaughtError("product_history_load_failed", error);
          // Of a range that is no longer picked, or that came with a wider one,
          // nothing is missing on screen.
          const loaded = historyRangesRef.current[productId] ?? 0;
          if (requestedDays === wantedDaysRef.current.get(productId) && loaded < requestedDays) {
            historyLoadingStore.fail(productId, isReloadNeeded(error));
          }
          return EMPTY_HISTORY;
        } finally {
          inFlightRef.current.delete(inFlightKey);

          // A product can have two ranges in flight at once — e.g. a viewport
          // -triggered 3M request still pending when the user switches to 1Y.
          // Each has its own key, so clearing the shared loading flag on the
          // first completion would present the narrower history as a finished
          // wider chart. Only clear once nothing is left for this product.
          const productPrefix = `${productId}:`;
          let stillLoading = false;
          for (const key of inFlightRef.current.keys()) {
            if (key.startsWith(productPrefix)) {
              stillLoading = true;
              break;
            }
          }
          if (!stillLoading) {
            historyLoadingStore.finish(productId);
          }
        }
      })();

      inFlightRef.current.set(inFlightKey, request);
      return request;
    },
    [historyLoadingStore, edition]
  );

  return {
    products,
    priceHistory,
    historyDays,
    loading,
    historyLoadingStore,
    ensureHistoryLoaded,
  };
}
