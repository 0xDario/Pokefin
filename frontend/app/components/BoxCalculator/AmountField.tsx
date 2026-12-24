"use client";

import { useId, useRef } from "react";
import type { Currency } from "../../lib/currency";
import { CURRENCY_SYMBOL } from "../../lib/format";
import { useEarlyInput } from "./hooks/useEarlyInput";
import { namesOtherCurrency, parseAmount } from "./recipeForm";

interface AmountFieldProps {
  label: string;
  hint: string;
  currency: Currency;
  /** The text in the field, so that it can be empty or half typed. */
  text: string;
  onChange: (text: string) => void;
}

/**
 * A price. Not type="number": that field drops the comma of "45,99", which
 * turns a French price into one that is a hundred times higher, and changes
 * its value when the page is scrolled.
 */
export default function AmountField({ label, hint, currency, text, onChange }: AmountFieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useEarlyInput(inputRef, onChange);
  const invalid = parseAmount(text, currency) === null;

  return (
    <div className="bg-white rounded-xl shadow-sm p-5">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700 mb-2">
        {label} ({currency})
      </label>
      <p id={`${id}-hint`} className="text-xs text-slate-500 mb-3">
        {hint}
      </p>
      <div className="relative">
        <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">
          {CURRENCY_SYMBOL[currency]}
        </span>
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          aria-describedby={invalid ? `${id}-hint ${id}-error` : `${id}-hint`}
          aria-invalid={invalid || undefined}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0.00"
          className={`w-full ${CURRENCY_SYMBOL[currency].length > 2 ? "pl-12" : "pl-9"} pr-3 py-2 rounded-lg border ${invalid ? "border-rose-500" : "border-slate-300"} bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] outline-none`}
        />
      </div>
      {invalid && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-xs text-rose-600">
          {namesOtherCurrency(text, currency)
            ? `This field is in ${currency}. Enter the amount in ${currency}, or switch the currency at the top.`
            : "Enter an amount such as 45.99."}
        </p>
      )}
    </div>
  );
}
