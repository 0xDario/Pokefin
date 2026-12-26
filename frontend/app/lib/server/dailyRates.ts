import "server-only";

import { unstable_cache } from "next/cache";
import { MARKET_CACHE_SECONDS } from "../cachePeriod";
import { CACHE_TAGS } from "../cacheTags";
import { logSupabaseError } from "../logger";
import { createMarketDataSupabaseClient } from "../marketDatabase";
import { NO_DAILY_RATES, type DailyRates } from "../purchaseCurrency";
import { currentRead } from "./currentRead";

/** Throws on a failure, so that it is not cached. */
async function fetchDailyRates(): Promise<DailyRates> {
  const { data, error } = await createMarketDataSupabaseClient().rpc("get_daily_exchange_rates");
  if (error) {
    logSupabaseError("daily_exchange_rates_failed", error);
    throw new Error("daily_exchange_rates_failed");
  }
  return (data ?? []) as DailyRates;
}

const getCachedDailyRates = unstable_cache(fetchDailyRates, ["daily-exchange-rates"], {
  revalidate: MARKET_CACHE_SECONDS,
  tags: [CACHE_TAGS.exchangeRate],
});

const readDailyRates = currentRead("current-daily-exchange-rates", fetchDailyRates, getCachedDailyRates);

/**
 * The exchange rate of every day we have one for (migration 0051), oldest
 * first. Empty when it could not be read: past amounts are then shown at
 * today's rate, and the page says so.
 */
export async function loadDailyRates(): Promise<DailyRates> {
  try {
    return await readDailyRates();
  } catch {
    return NO_DAILY_RATES;
  }
}
