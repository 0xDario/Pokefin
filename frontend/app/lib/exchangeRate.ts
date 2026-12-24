"use client";

import { DEFAULT_EXCHANGE_RATE, ExchangeRateSnapshot } from "./marketData";
import { getSupabase } from "./supabaseLoader";
import { logCaughtError } from "./logger";

/**
 * How long a fetched rate may be reused. Same clock as CLIENT_CACHE_TTL_MS in
 * clientMarketData.ts (review F150). Callers fetch once per mount, so a
 * long-lived tab picks up a newer rate on its next mount or client
 * navigation, not while a page stays open.
 */
export const EXCHANGE_RATE_TTL_MS = 60 * 60 * 1000;

let exchangeRateCache: ExchangeRateSnapshot | null = null;
let exchangeRateCachedAt = 0;
let exchangeRatePromise: Promise<ExchangeRateSnapshot> | null = null;

export async function fetchLatestExchangeRateClient(): Promise<ExchangeRateSnapshot> {
  if (
    exchangeRateCache &&
    Date.now() - exchangeRateCachedAt < EXCHANGE_RATE_TTL_MS
  ) {
    return exchangeRateCache;
  }

  if (exchangeRatePromise) {
    return exchangeRatePromise;
  }

  const request = (async (): Promise<ExchangeRateSnapshot> => {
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
      const rate = data.usd_to_cad;
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
        throw new Error("exchange_rates returned no usable usd_to_cad");
      }

      const snapshot: ExchangeRateSnapshot = {
        rate,
        date: data.recorded_at ?? null,
      };
      exchangeRateCache = snapshot;
      exchangeRateCachedAt = Date.now();
      return snapshot;
    } catch (error) {
      logCaughtError("client_exchange_rate_failed", error);
      // Never cached: one transient failure must not pin the hard-coded rate
      // into the tab. An expired real rate beats the constant, so prefer it.
      // No negative cache either: the next mount retries, which costs one
      // single-row query.
      return exchangeRateCache ?? { rate: DEFAULT_EXCHANGE_RATE, date: null };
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
