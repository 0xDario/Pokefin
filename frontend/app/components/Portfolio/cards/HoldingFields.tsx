"use client";

import { useId, type RefObject, type WheelEvent } from "react";
import { CURRENCIES, type Currency } from "../../../lib/currency";
import { CURRENCY_SYMBOL, formatInteger } from "../../../lib/format";
import { NOTES_MAX_LEN } from "../../../lib/validation";
import { conversionHint, type MoneyView } from "../../../lib/purchaseCurrency";
import {
  dateLimits,
  fieldError,
  notesLength,
  typedPrice,
  type HoldingFormError,
  type HoldingFormValues,
} from "./holdingForm";

interface HoldingFieldsProps {
  values: HoldingFormValues;
  onChange: (change: Partial<HoldingFormValues>) => void;
  view: MoneyView;
  /** The date the holding is stored with, when it is being edited. */
  storedDate?: string;
  quantityRef?: RefObject<HTMLInputElement | null>;
  error: HoldingFormError | null;
  /** The id of the element that shows the error. */
  errorId: string;
}

const LABEL = "block text-sm font-medium text-slate-700 mb-1";
const FIELD =
  "w-full border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900";
/** From here on the counter is shown. */
const NOTES_COUNTER_FROM = NOTES_MAX_LEN * 0.8;

/**
 * The wheel over a focused number field changes its number instead of
 * scrolling. The Edit dialog opens with the focus in Quantity, often right
 * under the pointer. Without the focus, the wheel scrolls.
 */
export const scrollInstead = (e: WheelEvent<HTMLInputElement>) => e.currentTarget.blur();

/** Quantity, price, purchase date and notes: the part the Add and Edit dialogs share. */
export default function HoldingFields({
  values,
  onChange,
  view,
  storedDate,
  quantityRef,
  error,
  errorId,
}: HoldingFieldsProps) {
  const id = useId();
  const { min, max } = dateLimits(storedDate);

  const price = typedPrice(values);
  // The dialog shows one currency and the page behind it another: say how they relate.
  const hint =
    values.currency !== view.currency && values.date && price !== null && price > 0
      ? conversionHint(price, values.currency, values.date, view)
      : null;
  const length = notesLength(values.notes);

  return (
    <>
      {/* On a phone the price gets the wider part, and on the narrowest ones
          its own line, so that "US$ 12500.50" fits. */}
      <div className="grid gap-4 min-[360px]:grid-cols-[2fr_3fr] sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-quantity`} className={LABEL}>
            Quantity
          </label>
          <input
            ref={quantityRef}
            id={`${id}-quantity`}
            type="number"
            min="1"
            step="1"
            value={values.quantity}
            onChange={(e) => onChange({ quantity: e.target.value })}
            onWheel={scrollInstead}
            {...fieldError(error, "quantity", errorId)}
            className={`${FIELD} px-4 py-2`}
          />
        </div>
        <div>
          <label htmlFor={`${id}-price`} className={LABEL}>
            {`Price Each (${values.currency})`}
          </label>
          <div className="relative">
            <span aria-hidden="true" className="absolute left-3 top-2.5 text-slate-500">
              {CURRENCY_SYMBOL[values.currency]}
            </span>
            <input
              id={`${id}-price`}
              // Not a number field, see lib/typedAmount.ts.
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={values.price}
              onChange={(e) => onChange({ price: e.target.value })}
              {...fieldError(error, "price", errorId, hint ? `${id}-hint` : undefined)}
              className={`${FIELD} pl-12 pr-2 py-2`}
            />
          </div>
        </div>
      </div>

      <div>
        <PaidInSwitch value={values.currency} onChange={(currency) => onChange({ currency })} />
        {hint && (
          <p id={`${id}-hint`} className="mt-1 text-sm text-slate-600">
            {hint}
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${id}-date`} className={LABEL}>
          Purchase Date
        </label>
        <input
          id={`${id}-date`}
          type="date"
          value={values.date}
          min={min}
          max={max}
          onChange={(e) => onChange({ date: e.target.value })}
          {...fieldError(error, "date", errorId)}
          className={`${FIELD} px-4 py-2`}
        />
      </div>

      <div>
        <label htmlFor={`${id}-notes`} className={LABEL}>
          Notes (optional)
        </label>
        {/* No maxLength: the browser would cut a pasted text without a word. */}
        <textarea
          id={`${id}-notes`}
          value={values.notes}
          onChange={(e) => onChange({ notes: e.target.value })}
          rows={2}
          {...fieldError(error, "notes", errorId, length >= NOTES_COUNTER_FROM ? `${id}-count` : undefined)}
          className={`${FIELD} px-4 py-2 resize-none placeholder:text-slate-500`}
          placeholder="e.g., Purchased from local game store"
        />
        {length >= NOTES_COUNTER_FROM && (
          <p
            id={`${id}-count`}
            className={`text-right text-xs ${length > NOTES_MAX_LEN ? "font-medium text-rose-700" : "text-slate-600"}`}
          >
            {`${formatInteger(length)} of ${formatInteger(NOTES_MAX_LEN)} characters`}
          </p>
        )}
      </div>
    </>
  );
}

/** Which currency the price was paid in. It names the typed number, so it never converts it. */
function PaidInSwitch({ value, onChange }: { value: Currency; onChange: (currency: Currency) => void }) {
  const name = useId();
  return (
    <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-700">
      <legend className="float-left mr-4 font-medium">Paid in</legend>
      {CURRENCIES.map((currency) => (
        <label key={currency} className="inline-flex min-h-6 cursor-pointer items-center gap-2">
          <input
            type="radio"
            name={name}
            value={currency}
            checked={value === currency}
            onChange={() => onChange(currency)}
            className="h-4 w-4 accent-[var(--pf-pokeblue)]"
          />
          {currency}
        </label>
      ))}
    </fieldset>
  );
}
