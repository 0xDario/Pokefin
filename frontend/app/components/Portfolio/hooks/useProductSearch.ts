"use client";

import { useCallback, useEffect, useState } from "react";
import { logCaughtError } from "../../../lib/logger";
import { searchProducts } from "../../../lib/portfolio";
import { isReloadNeeded } from "../../../lib/scriptNotLoaded";
import type { ProductSearchResult } from "../types";
import { useLatePrices } from "./useLatePrices";

interface UseProductSearchReturn {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  results: ProductSearchResult[];
  /** How many products match; `results` holds the best of them. */
  total: number;
  loading: boolean;
  error: string | null;
  /** Searching again cannot help, only loading the page again. */
  reloadNeeded: boolean;
  /** Search the same text again after a failure. */
  retry: () => void;
}

type SearchResponse = {
  query: string;
  results: ProductSearchResult[];
  total: number;
  error: string | null;
  reloadNeeded?: boolean;
};

const NO_RESULTS: ProductSearchResult[] = [];

/**
 * Debounced product search. A response is stored with the query it answers,
 * and only a response for the CURRENT query is shown, so a slower earlier
 * request can neither overwrite newer results nor clear the spinner early
 * (F110). The cleanup also drops any response that arrives after the query
 * changed. Everything else is derived during render: no setState runs
 * synchronously in the effect.
 */
export function useProductSearch(): UseProductSearchReturn {
  const [searchQuery, setSearchQuery] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (searchQuery.trim().length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchProducts(searchQuery).then(
        ({ products, total }) => {
          if (!cancelled) setResponse({ query: searchQuery, results: products, total, error: null });
        },
        (err: unknown) => {
          if (!cancelled) {
            // Never keep err.message: it can carry PostgREST or fetch wording.
            logCaughtError("product_search_failed", err);
            const reloadNeeded = isReloadNeeded(err);
            setResponse({
              query: searchQuery,
              results: [],
              total: 0,
              error: reloadNeeded
                ? "The search still could not be loaded. Reload the page to use it. What you entered here will be lost."
                : "Search failed. Please try again.",
              reloadNeeded,
            });
          }
        }
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, attempt]);

  useLatePrices(response?.results ?? NO_RESULTS, (results) =>
    setResponse((shown) => shown && { ...shown, results })
  );

  const retry = useCallback(() => {
    setResponse(null);
    setAttempt((n) => n + 1);
  }, []);

  const active = searchQuery.trim().length >= 2;
  const current = active && response?.query === searchQuery ? response : null;

  return {
    searchQuery,
    setSearchQuery,
    results: current?.results ?? NO_RESULTS,
    total: current?.total ?? 0,
    loading: active && current === null,
    error: current?.error ?? null,
    reloadNeeded: current?.reloadNeeded ?? false,
    retry,
  };
}
