"use client";

import { useEffect, useState, useCallback } from "react";
import { fetchLatestExchangeRateClient } from "../../../lib/exchangeRate";
import { Currency } from "../types";
import { formatMoney } from "../../../lib/format";
import { logCaughtError } from "../../../lib/logger";
import { DEFAULT_EXCHANGE_RATE } from "../../../lib/marketData";

/**
 * Hook to manage currency conversion and exchange rates
 *
 * @returns {Object} selectedCurrency, exchangeRate, loading, handlers, and utility functions
 */
export function useCurrencyConversion(initialExchangeRate?: number, initialCurrency: Currency = "CAD") {
  const [selectedCurrency, setSelectedCurrency] = useState<Currency>(initialCurrency);
  // Rate fetched in the browser when the server did not supply one; null until
  // the request settles. A server-supplied rate is read straight from the
  // argument, so nothing is copied into state inside an effect
  // (react-hooks/set-state-in-effect).
  const [fetchedRate, setFetchedRate] = useState<number | null>(null);
  const serverRate = initialExchangeRate ? initialExchangeRate : null;

  useEffect(() => {
    if (serverRate !== null) return;
    let cancelled = false;
    fetchLatestExchangeRateClient()
      .then((result) => {
        if (!cancelled) setFetchedRate(result.rate);
      })
      .catch((error: unknown) => {
        logCaughtError("exchange_rate_load_failed", error);
        if (!cancelled) setFetchedRate(DEFAULT_EXCHANGE_RATE);
      });
    return () => {
      cancelled = true;
    };
  }, [serverRate]);

  const exchangeRate = serverRate ?? fetchedRate ?? DEFAULT_EXCHANGE_RATE;
  const exchangeRateLoading = serverRate === null && fetchedRate === null;

  // Helper function to convert prices based on selected currency - memoized
  const convertPrice = useCallback((usdPrice: number | null | undefined): number => {
    if (!usdPrice) return 0;
    return selectedCurrency === "CAD" ? usdPrice * exchangeRate : usdPrice;
  }, [selectedCurrency, exchangeRate]);

  // Helper function to format price with currency symbol - memoized.
  // A missing price renders as "--", never as a currency amount: null here
  // means the price is unknown — nothing was ever scraped, or the newest one
  // is past PRICE_STALENESS_TOLERANCE_DAYS and the guard in marketPulse.ts
  // withheld it — and "$0.00" reads as a real, and very wrong, market price.
  // Formatting lives in lib/format.ts (formatMoney). A literal 0 still
  // formats as 0.00; the scraper rejects non-positive prices, so it does not
  // occur for products, and calculator subtotals do legitimately reach 0.
  const formatPrice = useCallback((usdPrice: number | null | undefined): string => {
    if (usdPrice === null || usdPrice === undefined || Number.isNaN(usdPrice)) {
      return "--";
    }
    const price = selectedCurrency === "CAD" ? usdPrice * exchangeRate : usdPrice;
    return formatMoney(price, selectedCurrency);
  }, [selectedCurrency, exchangeRate]);

  return {
    selectedCurrency,
    exchangeRate,
    exchangeRateLoading,
    setSelectedCurrency,
    convertPrice,
    formatPrice,
  };
}
