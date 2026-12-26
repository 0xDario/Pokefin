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
import { amountDigits, namesOtherCurrency } from "../../../lib/typedAmount";
import { paidPrice, toPurchasePriceInput } from "../../../lib/purchaseCurrency";
import type { HoldingWithProduct, NewHoldingInput, ProductSearchResult, UpdateHolding } from "../types";

/** What the Add and Edit forms hold: the text as typed. */
export type HoldingFormValues = {
  quantity: string;
  price: string;
  /** The currency the price was paid in. */
  currency: Currency;
  date: string;
  notes: string;
};

/** The Add form as it was sent, to open it again after a failure. */
export type AddDraft = {
  product: ProductSearchResult;
  values: HoldingFormValues;
  isPriceTyped: boolean;
  /** Its key, so that the same holding is not added twice. */
  attempt: { signature: string; key: string };
};

/** The same for two attempts to add the same holding. */
export const addSignature = (holding: Partial<NewHoldingInput>): string =>
  JSON.stringify({ ...holding, client_idempotency_key: undefined });

/** The same for the Edit form. `failed`: these values and those of earlier attempts, see changedFields. */
export type EditDraft = {
  holding: HoldingWithProduct;
  values: HoldingFormValues;
  failed: HoldingFormValues[];
  /** What was sent. */
  updates: UpdateHolding;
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

/** The typed price of one unit, or null while there is none that can be read. */
export function typedPrice({ price, currency }: Pick<HoldingFormValues, "price" | "currency">): number | null {
  const digits = amountDigits(price, currency);
  return digits ? Number(digits) : null;
}

export const PRICE_MISSING_MESSAGE = "Enter what you paid for one. Use 0 for a gift.";
export const PRICE_UNREADABLE_MESSAGE = "Enter the price as an amount such as 129.99.";
export const otherCurrencyMessage = (currency: Currency) =>
  `The price is set to ${currency}. Enter it in ${currency}, or choose ${currency === "CAD" ? "USD" : "CAD"} next to "Paid in".`;
export const notesTooLongMessage = (length: number) =>
  `Notes can have up to ${formatInteger(NOTES_MAX_LEN)} characters, and yours has ${formatInteger(length)}. Shorten it to save.`;

/** Counted like clampNotes() on the server, which would cut off the rest. */
export const notesLength = (notes: string) => notes.trim().length;

/** What is wrong with the form, and the field to correct. No field: the save itself failed. */
export type HoldingFormError = { field: keyof HoldingFormValues | "product" | null; message: string };

/** The attributes that tie a field to the error about it. */
export const fieldError = (error: HoldingFormError | null, field: HoldingFormError["field"], errorId: string, describedBy?: string) =>
  error?.field === field
    ? { "aria-invalid": true, "aria-describedby": [describedBy, errorId].filter(Boolean).join(" ") }
    : { "aria-describedby": describedBy };

/** Once its field is changed, the error no longer says anything about it. "Paid in" is a part of the price. */
export const withoutCorrected = (error: HoldingFormError | null, change: Partial<HoldingFormValues>) =>
  error?.field && (error.field in change || (error.field === "price" && "currency" in change)) ? null : error;

/** The typed values as numbers, or the first problem. `known` are stored values, which are valid as they are. */
export function parseHoldingForm(
  values: HoldingFormValues,
  known?: HoldingFormValues
): { ok: true; value: ParsedHolding } | { ok: false; error: HoldingFormError } {
  const fail = (field: keyof HoldingFormValues, message: string) => ({ ok: false, error: { field, message } }) as const;
  const quantity = Number(values.quantity); // 0 when it is empty
  if (!isValidQuantity(quantity)) return fail("quantity", QUANTITY_MESSAGE);
  // An empty price is not a gift.
  if (amountDigits(values.price, values.currency) === "") return fail("price", PRICE_MISSING_MESSAGE);
  if (namesOtherCurrency(values.price, values.currency)) return fail("price", otherCurrencyMessage(values.currency));
  const price = typedPrice(values);
  if (price === null) return fail("price", PRICE_UNREADABLE_MESSAGE);
  if (!isValidPrice(price)) return fail("price", PRICE_MESSAGE);
  if (values.date !== known?.date && !isValidPastDate(values.date, maxPurchaseDateKey())) {
    return fail("date", DATE_MESSAGE);
  }
  const length = notesLength(values.notes);
  if (length > NOTES_MAX_LEN) return fail("notes", notesTooLongMessage(length));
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

/** Whether a later save of the holding sets everything that this one was to change, to these or other values. */
export const isReplacedBy = ({ updates }: EditDraft, later: UpdateHolding): boolean =>
  Object.keys(updates).every(
    // A price is saved with its currency, and in another field for each.
    (field) => field in later || (field.startsWith("purchase_price_") && "purchase_currency" in later)
  );

/** The attempt as if it had started from the holding as it is now. The fields that nobody touched may have changed since. */
export function onTopOf(draft: EditDraft, now: HoldingWithProduct): EditDraft {
  const before = formValuesOf(draft.holding);
  const wasTouched = (field: keyof HoldingFormValues) => draft.failed.some((attempt) => attempt[field] !== before[field]);
  const { price, currency, ...current } = formValuesOf(now);
  const untouched: Partial<HoldingFormValues> = {
    ...Object.fromEntries(Object.entries(current).filter(([field]) => !wasTouched(field as keyof HoldingFormValues))),
    ...(!wasTouched("price") && !wasTouched("currency") && { price, currency }),
  };
  const update = (values: HoldingFormValues) => ({ ...values, ...untouched });
  return { ...draft, holding: now, values: update(draft.values), failed: draft.failed.map(update) };
}

/** Whether the holding has what was typed: another attempt, or this one after all, saved it. */
export function isAlreadySaved({ holding, values }: EditDraft): boolean {
  const saved = formValuesOf(holding);
  return (
    values.quantity === saved.quantity &&
    values.date === saved.date &&
    values.currency === saved.currency &&
    typedPrice(values) === typedPrice(saved) &&
    values.notes.trim() === saved.notes.trim()
  );
}

/** The limits of the date field. A stored date outside them must not block saving another field. */
export function dateLimits(stored?: string): { min?: string; max: string } {
  const max = maxPurchaseDateKey();
  return {
    min: stored !== undefined && stored < EARLIEST_PURCHASE_DATE ? undefined : EARLIEST_PURCHASE_DATE,
    max: stored !== undefined && stored > max ? stored : max,
  };
}
