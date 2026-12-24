"use client";

import { useEffect, useState } from "react";
import { searchProducts } from "../../../lib/portfolio";
import type { ProductSearchResult } from "../types";

interface UseProductSearchReturn {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  results: ProductSearchResult[];
  loading: boolean;
  error: string | null;
}

type SearchResponse = {
  query: string;
  results: ProductSearchResult[];
  error: string | null;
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

  useEffect(() => {
    if (searchQuery.trim().length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchProducts(searchQuery).then(
        (results) => {
          if (!cancelled) setResponse({ query: searchQuery, results, error: null });
        },
        (err: unknown) => {
          if (!cancelled) {
            setResponse({
              query: searchQuery,
              results: [],
              error: err instanceof Error ? err.message : "Search failed",
            });
          }
        }
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const active = searchQuery.trim().length >= 2;
  const current = active && response?.query === searchQuery ? response : null;

  return {
    searchQuery,
    setSearchQuery,
    results: current?.results ?? NO_RESULTS,
    loading: active && current === null,
    error: current?.error ?? null,
  };
}
