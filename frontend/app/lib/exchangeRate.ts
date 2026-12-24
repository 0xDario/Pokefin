"use client";

import {
  isExchangeRateStale,
  toExchangeRateSnapshot,
  type ExchangeRateSnapshot,
} from "./currency";
import { getSupabase } from "./supabaseLoader";
import { logCaughtError } from "./logger";

/**
 * How long a fetched rate may be reused. Same clock as CLIENT_CACHE_TTL_MS in
 * clientMarketData.ts (review F150). Only asked for by CurrencyProvider, and
 * only when the server had no rate.
 */
export const EXCHANGE_RATE_TTL_MS = 60 * 60 * 1000;

let exchangeRateCache: ExchangeRateSnapshot | null = null;
let exchangeRateCachedAt = 0;
let exchangeRatePromise: Promise<ExchangeRateSnapshot | null> | null = null;
// Reported at most once per tab; the server reports the same condition once
// per cache fill (serverMarketData.ts, exchange_rate_stale).
let staleRateReported = false;

/** The newest stored rate, or null when it could not be read. Never rejects. */
export async function fetchLatestExchangeRateClient(): Promise<ExchangeRateSnapshot | null> {
  if (
    exchangeRateCache &&
    Date.now() - exchangeRateCachedAt < EXCHANGE_RATE_TTL_MS
  ) {
    return exchangeRateCache;
  }

  if (exchangeRatePromise) {
    return exchangeRatePromise;
  }

  const request = (async (): Promise<ExchangeRateSnapshot | null> => {
    try {
      const supabase = await getSupabase();
      const { data, error } = await supabase
        .from("exchange_rates")
        .select("usd_to_cad, recorded_at")
        .order("recorded_at", { ascending: false })
        .limit(1)
        .single();

      if (error || !data) {
        throw error ?? new Error("No exchange rate data found.");
      }
      const snapshot = toExchangeRateSnapshot(data);
      if (!staleRateReported && isExchangeRateStale(snapshot.date)) {
        staleRateReported = true;
        logCaughtError(
          "client_exchange_rate_stale",
          new Error(`Newest exchange_rates row is ${snapshot.date}`)
        );
      }
      exchangeRateCache = snapshot;
      exchangeRateCachedAt = Date.now();
      return snapshot;
    } catch (error) {
      logCaughtError("client_exchange_rate_failed", error);
      // Not cached, so the next call retries. An expired real rate is still a
      // real rate with its date; without one the answer is "unknown".
      return exchangeRateCache;
    }
  })();

  // Cleared here, not in a finally inside the IIFE: if the query threw
  // synchronously, that finally would run before this assignment and leave a
  // settled promise in exchangeRatePromise for the life of the tab.
  exchangeRatePromise = request;
  try {
    return await request;
  } finally {
    if (exchangeRatePromise === request) {
      exchangeRatePromise = null;
    }
  }
}
