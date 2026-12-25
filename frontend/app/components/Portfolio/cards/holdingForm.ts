import {
  EARLIEST_PURCHASE_DATE,
  NOTES_MAX_LEN,
  isValidPastDate,
  isValidPrice,
  isValidQuantity,
  maxPurchaseDateKey,
} from "../../../lib/validation";
import { DATE_MESSAGE, PRICE_MESSAGE, QUANTITY_MESSAGE } from "../../../lib/portfolioInput";
import { formatInteger } from "../../../lib/format";
import type { Currency } from "../../../lib/currency";
import { paidPrice, toPurchasePriceInput } from "../../../lib/purchaseCurrency";
import type { HoldingWithProduct, UpdateHolding } from "../types";

/** What the Add and Edit forms hold: the text as typed. */
export type HoldingFormValues = {
  quantity: string;
  price: string;
  /** The currency the price was paid in. */
  currency: Currency;
  date: string;
  notes: string;
};

export type ParsedHolding = {
  quantity: number;
  price: number;
  date: string;
  notes: string | null;
};

/** "33.33" for 33.33, but every decimal of 33.3333: the form never shows a price it would change. */
export function priceText(amount: number): string {
  const cents = amount.toFixed(2);
  return Number(cents) === amount ? cents : String(Number(amount.toFixed(6)));
}

export function formValuesOf(holding: HoldingWithProduct): HoldingFormValues {
  const paid = paidPrice(holding);
  return {
    quantity: String(holding.quantity),
    price: priceText(paid.amount),
    currency: paid.currency,
    date: holding.purchase_date,
    notes: holding.notes ?? "",
  };
}

/** Number("") is 0, and an empty price is not a gift. */
const toNumber = (text: string) => (text.trim() === "" ? Number.NaN : Number(text));

export const PRICE_MISSING_MESSAGE = "Enter what you paid for one. Use 0 for a gift.";
export const notesTooLongMessage = (length: number) =>
  `Notes can have up to ${formatInteger(NOTES_MAX_LEN)} characters, and yours has ${formatInteger(length)}. Shorten it to save.`;

/** Counted like clampNotes() on the server, which would cut off the rest. */
export const notesLength = (notes: string) => notes.trim().length;

/** The typed values as numbers, or the first problem. `known` are stored values, which are valid as they are. */
export function parseHoldingForm(
  values: HoldingFormValues,
  known?: HoldingFormValues
): { ok: true; value: ParsedHolding } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false, error }) as const;
  const quantity = toNumber(values.quantity);
  if (!isValidQuantity(quantity)) return fail(QUANTITY_MESSAGE);
  if (values.price.trim() === "") return fail(PRICE_MISSING_MESSAGE);
  const price = toNumber(values.price);
  if (!isValidPrice(price)) return fail(PRICE_MESSAGE);
  if (values.date !== known?.date && !isValidPastDate(values.date, maxPurchaseDateKey())) {
    return fail(DATE_MESSAGE);
  }
  const length = notesLength(values.notes);
  if (length > NOTES_MAX_LEN) return fail(notesTooLongMessage(length));
  return { ok: true, value: { quantity, price, date: values.date, notes: values.notes.trim() || null } };
}

/**
 * Only what the visitor changed in the form. The rest may have been changed in
 * another tab since this page loaded, and a price can have more decimals than
 * the form shows. Null when nothing changed.
 *
 * `failed` are the values of earlier attempts. One of them may have been saved
 * although its answer was lost, so what it changed is sent again, also when it
 * is back at its old value.
 */
export function changedFields(
  values: HoldingFormValues,
  before: HoldingFormValues,
  parsed: ParsedHolding,
  holding: HoldingWithProduct,
  failed: readonly HoldingFormValues[] = []
): UpdateHolding | null {
  const wasChanged = (field: keyof HoldingFormValues) =>
    [values, ...failed].some((attempt) => attempt[field] !== before[field]);
  // "This was in CAD": the same number in the other currency.
  const amount = values.price !== before.price ? parsed.price : paidPrice(holding).amount;
  const updates: UpdateHolding = {
    ...(wasChanged("quantity") && { quantity: parsed.quantity }),
    ...(wasChanged("date") && { purchase_date: parsed.date }),
    ...(wasChanged("notes") && { notes: parsed.notes }),
    ...((wasChanged("price") || wasChanged("currency")) &&
      toPurchasePriceInput(amount, values.currency)),
  };
  return Object.keys(updates).length > 0 ? updates : null;
}

/** The limits of the date field. A stored date outside them must not block saving another field. */
export function dateLimits(stored?: string): { min?: string; max: string } {
  const max = maxPurchaseDateKey();
  return {
    min: stored !== undefined && stored < EARLIEST_PURCHASE_DATE ? undefined : EARLIEST_PURCHASE_DATE,
    max: stored !== undefined && stored > max ? stored : max,
  };
}
