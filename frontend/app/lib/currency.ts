/**
 * Currency helpers shared by server and client code. Every price is stored in
 * USD; CAD exists only on screen. No React and no Supabase in here.
 *
 * There is no default exchange rate on purpose: a rate is a real reading with
 * its date, or null. Components do not call these helpers, they use
 * useCurrency() or <Price> (see context/CurrencyContext.tsx).
 */
import {
  formatMoney,
  recordedAtDateKey,
  type CurrencyCode,
  type FormatMoneyOptions,
} from "./format";

export type Currency = CurrencyCode;

/** Display currency before a visitor picks one, and what the server renders. */
export const DEFAULT_CURRENCY: Currency = "CAD";

export const CURRENCIES: readonly Currency[] = ["USD", "CAD"];

/** A rate that was read from exchange_rates. "No rate" is null, never a guess. */
export type ExchangeRateSnapshot = {
  /** CAD for one USD. */
  rate: number;
  /** The day the Bank of Canada published it, YYYY-MM-DD. Not an instant. */
  date: string;
};

export function isCurrency(value: unknown): value is Currency {
  return value === "USD" || value === "CAD";
}

/**
 * A row of exchange_rates as a snapshot. Throws when it holds no usable rate.
 *
 * recorded_at is the bank's calendar date stored as midnight. Only its date
 * part is kept: read as an instant it is the evening before in Toronto.
 */
export function toExchangeRateSnapshot(
  row: { usd_to_cad?: unknown; recorded_at?: unknown } | null | undefined
): ExchangeRateSnapshot {
  const rate = row?.usd_to_cad;
  const recordedAt = row?.recorded_at;
  const date = typeof recordedAt === "string" ? recordedAtDateKey(recordedAt) : null;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
    throw new Error("exchange_rates returned no usable usd_to_cad");
  }
  if (date === null) {
    throw new Error("exchange_rates returned a rate without a date");
  }
  return { rate, date };
}

/** A USD amount in `currency`. null when the amount, or the rate it needs, is unknown. */
export function convertUsd(
  usd: number | null | undefined,
  currency: Currency,
  rate: number | null
): number | null {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return null;
  if (currency === "USD") return usd;
  return rate === null ? null : usd * rate;
}

/**
 * An amount a person typed in `from`, in `to`, rounded to cents. Always convert
 * from the typed amount: converting a converted one loses a cent (39.99 -> 40).
 */
export function convertAmount(
  amount: number,
  from: Currency,
  to: Currency,
  rate: number | null
): number | null {
  if (from === to || amount === 0) return amount;
  if (rate === null) return null;
  return Math.round((to === "CAD" ? amount * rate : amount / rate) * 100) / 100;
}

/** A USD amount converted and printed in `currency`: "C$244.51", "US$170.07" or "--". */
export function formatUsd(
  usd: number | null | undefined,
  currency: Currency,
  rate: number | null,
  options?: FormatMoneyOptions
): string {
  return formatMoney(convertUsd(usd, currency, rate), currency, options);
}

/**
 * The Bank of Canada publishes one USD/CAD rate per business day, in the late
 * afternoon Eastern. Four business days covers a long weekend plus a late
 * publication; an older rate means collection is broken (review N05).
 */
export const EXCHANGE_RATE_MAX_AGE_BUSINESS_DAYS = 4;

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Weekdays after `fromKey` up to and including `toKey` (both YYYY-MM-DD, UTC
 * calendar days). 0 when `toKey` is not after `fromKey` or a key is malformed.
 */
export function businessDaysBetween(fromKey: string, toKey: string): number {
  if (!DATE_KEY.test(fromKey) || !DATE_KEY.test(toKey)) return 0;
  const end = Date.parse(`${toKey}T00:00:00Z`);
  let count = 0;
  for (let ms = Date.parse(`${fromKey}T00:00:00Z`) + ONE_DAY_MS; ms <= end; ms += ONE_DAY_MS) {
    const weekday = new Date(ms).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  return count;
}

/**
 * Whether a rate is older than EXCHANGE_RATE_MAX_AGE_BUSINESS_DAYS. For error
 * reports. Never call it while rendering: the answer depends on the clock.
 */
export function isExchangeRateStale(
  date: string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!date) return false;
  return (
    businessDaysBetween(date.slice(0, 10), now.toISOString().slice(0, 10)) >
    EXCHANGE_RATE_MAX_AGE_BUSINESS_DAYS
  );
}
