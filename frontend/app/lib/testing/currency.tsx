import type { ReactNode } from "react";
import {
  CURRENCY_STORAGE_KEY,
  CurrencyProvider,
  resetCurrencyPreferenceForTests,
} from "../../context/CurrencyContext";
import type { Currency } from "../currency";

export const TEST_RATE_DATE = "2026-09-25T04:00:00";

/**
 * For tests: `render(ui, { wrapper: currencyWrapper("CAD", 1.5) })` renders as
 * for a visitor who chose CAD. A component rendered without it shows USD.
 */
export function currencyWrapper(currency: Currency, rate: number | null = 1.36) {
  resetCurrencyPreferenceForTests();
  window.localStorage.setItem(CURRENCY_STORAGE_KEY, currency);
  const initialRate = rate === null ? null : { rate, date: TEST_RATE_DATE };
  return function CurrencyWrapper({ children }: { children: ReactNode }) {
    return <CurrencyProvider initialRate={initialRate}>{children}</CurrencyProvider>;
  };
}
