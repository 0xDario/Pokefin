"use client";

import { useId } from "react";
import { useCurrency } from "../../../context/CurrencyContext";
import { CURRENCIES, type Currency } from "../../../lib/currency";
import { formatDateOnly } from "../../../lib/format";

interface CurrencySelectorProps {
  /** Only for a page with amounts in its own currency (the box calculator). */
  value?: Currency;
  /** Replaces the default, which remembers the choice for the whole site. */
  onChange?: (currency: Currency) => void;
}

/** Why a visitor who wants CAD gets US dollars: no exchange rate. Nothing otherwise. */
export function CurrencyNotice({ className = "" }: { className?: string }) {
  const { exchangeRateStatus, preferredCurrency } = useCurrency();
  if (exchangeRateStatus !== "unavailable" || preferredCurrency === "USD") return null;
  return (
    <p role="status" className={`text-xs font-medium text-amber-800 ${className}`}>
      We could not get the exchange rate, so prices are in US dollars for now.
    </p>
  );
}

/**
 * The USD/CAD switch, with the rate in use and its date. The choice applies to
 * the whole site; see context/CurrencyContext.tsx.
 */
export default function CurrencySelector({ value, onChange }: CurrencySelectorProps) {
  const labelId = useId();
  const { currency, setCurrency, exchangeRate, exchangeRateDate, exchangeRateStatus } =
    useCurrency();
  const selected = value ?? currency;

  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2 w-full sm:w-auto">
      <span id={labelId} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Currency
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div
          role="group"
          aria-labelledby={labelId}
          className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5"
        >
          {CURRENCIES.map((option) => {
            const active = selected === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => (onChange ?? setCurrency)(option)}
                aria-pressed={active}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
                  active
                    ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                {option === "USD" ? "🇺🇸 USD" : "🇨🇦 CAD"}
              </button>
            );
          })}
        </div>
        {exchangeRate !== null && (
          <span className="text-[11px] font-medium text-slate-500 tabular-nums">
            <span className="whitespace-nowrap">1 USD = {exchangeRate.toFixed(4)} CAD</span>{" "}
            {/* The Bank of Canada's business day, stored as midnight: a date, not a moment. */}
            <span className="whitespace-nowrap">({formatDateOnly(exchangeRateDate)})</span>
          </span>
        )}
        {exchangeRateStatus === "loading" && (
          <span className="text-[11px] font-medium text-slate-500">Loading the exchange rate…</span>
        )}
        {selected === currency && <CurrencyNotice />}
      </div>
    </div>
  );
}
