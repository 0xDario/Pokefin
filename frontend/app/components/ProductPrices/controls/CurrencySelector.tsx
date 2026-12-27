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

/** The rate in use and the day the bank published it. */
export function ExchangeRate() {
  const { exchangeRate, exchangeRateDate, exchangeRateStatus } = useCurrency();
  if (exchangeRate !== null) {
    return (
      <span className="text-[11px] font-medium text-slate-500 tabular-nums">
        <span className="whitespace-nowrap">{`1 USD = ${exchangeRate.toFixed(4)} CAD`}</span>{" "}
        <span className="whitespace-nowrap">{`(${formatDateOnly(exchangeRateDate)})`}</span>
      </span>
    );
  }
  if (exchangeRateStatus !== "loading") return null;
  return (
    <span className="text-[11px] font-medium text-slate-500">Loading the exchange rate…</span>
  );
}

/** For a page whose prices follow the switch in the header. */
export function ExchangeRateNote() {
  const { currency, exchangeRate } = useCurrency();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* Without a rate, the notice says it. */}
      {exchangeRate !== null && (
        <span className="text-[11px] font-semibold text-slate-600">{`Prices in ${currency}`}</span>
      )}
      <ExchangeRate />
      <CurrencyNotice />
    </div>
  );
}

/**
 * Once near the returns of a page whose prices are in CAD: a year in which the
 * US dollar rose can be a loss here and a gain for a Canadian. Kept in place
 * but hidden for a visitor who chose USD, whose page would otherwise jump: it
 * arrives in CAD and switches once React runs.
 */
export function ReturnsCurrencyNote() {
  const { currency } = useCurrency();
  return (
    <span className={currency === "CAD" ? undefined : "invisible"}>
      Returns are measured on US dollar prices, so they are the same in both currencies.
    </span>
  );
}

interface CurrencySwitchProps extends CurrencySelectorProps {
  /** The id of the visible text that names it. Without one it is called "Currency". */
  labelledBy?: string;
  /** Without the flags, for the site header. */
  compact?: boolean;
}

/** The two buttons. The one for the whole site is in the header. */
export function CurrencySwitch({ value, onChange, labelledBy, compact = false }: CurrencySwitchProps) {
  const { currency, setCurrency } = useCurrency();
  const selected = value ?? currency;
  return (
    <div
      role="group"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : "Currency"}
      className="inline-flex shrink-0 rounded-lg border border-slate-300 bg-white p-0.5"
    >
      {CURRENCIES.map((option) => {
        const active = selected === option;
        return (
          <button
            key={option}
            type="button"
            onClick={() => (onChange ?? setCurrency)(option)}
            aria-pressed={active}
            className={`${compact ? "px-2.5 py-2" : "px-3 py-1.5"} rounded-md text-xs font-semibold transition-colors focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
              active
                ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            {compact ? option : option === "USD" ? "🇺🇸 USD" : "🇨🇦 CAD"}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The switch with its label and the rate, for a page with amounts in a currency
 * of its own: the box calculator, which the header leaves to it. Other pages
 * use the switch in the header and show an <ExchangeRateNote />.
 */
export default function CurrencySelector({ value, onChange }: CurrencySelectorProps) {
  const labelId = useId();
  const { currency } = useCurrency();
  const selected = value ?? currency;

  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2 w-full sm:w-auto">
      <span id={labelId} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Currency
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <CurrencySwitch value={value} onChange={onChange} labelledBy={labelId} />
        <ExchangeRate />
        {selected === currency && <CurrencyNotice />}
      </div>
    </div>
  );
}
