"use client";

/**
 * The display currency of the whole site.
 *
 *   In a client component:   const { formatPrice } = useCurrency();
 *                            formatPrice(product.usd_price)      "C$244.51"
 *   In a server component:   <Price usd={product.usd_price} />   (components/Price.tsx)
 *   The switch:              in the site header. A page with prices shows <ExchangeRateNote />
 *                            (components/ProductPrices/controls/CurrencySelector.tsx).
 *
 * - Pass USD amounts, always. Do not convert, and do not write a currency
 *   symbol by hand: formatPrice prints "C$" or "US$", never a bare "$".
 * - The choice is one preference, CAD until the visitor picks, kept in
 *   localStorage and shared by every page and tab. setCurrency() is for event
 *   handlers.
 * - Pages are cached and shared by all visitors, so the server and the first
 *   browser render use CAD. A visitor who chose USD gets it in the render right
 *   after, with no hydration error.
 * - There is no made-up exchange rate. The root layout reads the rate
 *   (getCachedExchangeRate). When it could not, exchangeRate is null, currency
 *   is "USD" whatever the visitor chose, CurrencyNotice says why, and this
 *   provider keeps trying in the browser.
 * - In a page that stays open the rate is renewed together with the prices, and
 *   never alone: an old price at today's rate looks like today's price. See
 *   components/FreshFigures.tsx and usePortfolioData.ts.
 * - For amounts a person typed in some currency (the box calculator), use
 *   convertUsd and formatUsd from lib/currency.ts with that currency.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  DEFAULT_CURRENCY,
  convertUsd,
  formatUsd,
  isCurrency,
  type Currency,
  type ExchangeRateSnapshot,
} from "../lib/currency";
import type { FormatMoneyOptions } from "../lib/format";
import { logCaughtError } from "../lib/logger";

export const CURRENCY_STORAGE_KEY = "pokefin.currency";

/** How long to wait before asking for the rate again while there is none. */
export const RATE_RETRY_MS = 60_000;

export type CurrencyContextValue = {
  /** The currency prices are shown in. "USD" while there is no exchange rate. */
  currency: Currency;
  /** What the visitor chose, or CAD. Differs from `currency` only without a rate. */
  preferredCurrency: Currency;
  /** Remember the visitor's choice for the whole site. */
  setCurrency: (currency: Currency) => void;
  /** A newer rate, from whoever loads newer prices in the browser. Take both in one render. */
  takeExchangeRate: (rate: ExchangeRateSnapshot) => void;
  /** CAD for one USD, or null when no real rate could be read. */
  exchangeRate: number | null;
  /** The day that rate is for, YYYY-MM-DD. Print it with formatDateOnly. */
  exchangeRateDate: string | null;
  /** "unavailable": the server and the browser both failed to read a rate. */
  exchangeRateStatus: "ready" | "loading" | "unavailable";
  /** A USD amount in `currency`. null for a missing amount. */
  convertPrice: (usd: number | null | undefined) => number | null;
  /** A USD amount, converted and labelled. "--" for a missing amount. */
  formatPrice: (usd: number | null | undefined, options?: FormatMoneyOptions) => string;
};

// The preference: localStorage, plus memory for when storage is blocked
// (private mode, disabled site data).
let memoryCurrency: Currency | null = null;
const listeners = new Set<() => void>();

function readStored(): string | null {
  try {
    return window.localStorage.getItem(CURRENCY_STORAGE_KEY);
  } catch {
    return null;
  }
}

function readPreference(): Currency {
  if (memoryCurrency) return memoryCurrency;
  const stored = readStored();
  return isCurrency(stored) ? stored : DEFAULT_CURRENCY;
}

function writePreference(currency: Currency): void {
  memoryCurrency = currency;
  try {
    window.localStorage.setItem(CURRENCY_STORAGE_KEY, currency);
  } catch {
    // Storage is unavailable: the choice lasts until this tab reloads.
  }
  listeners.forEach((listener) => listener());
}

function subscribePreference(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the preference, or cleared the storage (key null).
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CURRENCY_STORAGE_KEY && event.key !== null) return;
    memoryCurrency = null;
    listener();
  };
  // A page that waits in the browser's memory for Back is told nothing. Without
  // a stored choice there is only the one in memory.
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || !isCurrency(readStored())) return;
    memoryCurrency = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", onPageShow);
  };
}

const getServerPreference = (): Currency => DEFAULT_CURRENCY;

/** Test helper: forget the preference kept in memory. Never call from app code. */
export function resetCurrencyPreferenceForTests(): void {
  memoryCurrency = null;
}

function buildValue(
  preference: Currency,
  setCurrency: (currency: Currency) => void,
  takeExchangeRate: (rate: ExchangeRateSnapshot) => void,
  snapshot: ExchangeRateSnapshot | null,
  failed: boolean
): CurrencyContextValue {
  const rate = snapshot?.rate ?? null;
  const currency = rate === null ? "USD" : preference;
  return {
    currency,
    preferredCurrency: preference,
    setCurrency,
    takeExchangeRate,
    exchangeRate: rate,
    exchangeRateDate: snapshot?.date ?? null,
    exchangeRateStatus: snapshot ? "ready" : failed ? "unavailable" : "loading",
    convertPrice: (usd) => convertUsd(usd, currency, rate),
    formatPrice: (usd, options) => formatUsd(usd, currency, rate, options),
  };
}

// Outside the provider (a unit test of one component) nothing is known about
// the rate, so prices are the stored USD amounts.
const CurrencyContext = createContext<CurrencyContextValue>(
  buildValue(DEFAULT_CURRENCY, writePreference, () => {}, null, false)
);

export function CurrencyProvider({
  initialRate,
  children,
}: {
  /** What the server read. null: it had none, so the browser asks. */
  initialRate: ExchangeRateSnapshot | null;
  children: ReactNode;
}) {
  const preference = useSyncExternalStore(
    subscribePreference,
    readPreference,
    getServerPreference
  );

  const [browserRate, setBrowserRate] = useState<ExchangeRateSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, tryAgain] = useReducer((count: number) => count + 1, 0);
  const snapshot =
    initialRate && browserRate
      ? browserRate.date >= initialRate.date
        ? browserRate
        : initialRate
      : (initialRate ?? browserRate);
  const missing = snapshot === null;

  useEffect(() => {
    if (!missing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      // Loaded on demand: it needs supabase-js, which stays out of every page's
      // first download (review F011).
      void import("../lib/exchangeRate")
        .then(({ fetchLatestExchangeRateClient }) => fetchLatestExchangeRateClient())
        .catch((error: unknown) => {
          logCaughtError("exchange_rate_load_failed", error);
          return null;
        })
        .then((rate) => {
          if (cancelled) return;
          if (rate) return setBrowserRate(rate);
          setFailed(true);
          timer = setTimeout(load, RATE_RETRY_MS);
        });
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [missing, attempt]);

  const setCurrency = useCallback(
    (currency: Currency) => {
      writePreference(currency);
      // Asking for CAD without a rate is asking for the rate.
      if (missing) tryAgain();
    },
    [missing]
  );

  const value = useMemo(
    () => buildValue(preference, setCurrency, setBrowserRate, snapshot, failed),
    [preference, setCurrency, snapshot, failed]
  );

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyContextValue {
  return useContext(CurrencyContext);
}
