import type { HoldingWithProduct } from "../types";
import { changedFields, dateLimits, formValuesOf, parseHoldingForm, typedPrice, withoutCorrected, type HoldingFormValues } from "../cards/holdingForm";

const stored = (change: Partial<HoldingWithProduct> = {}) =>
  ({
    id: 1,
    quantity: 3,
    purchase_price_usd: 33.3333,
    purchase_date: "2026-01-15",
    notes: "shelf 3",
    ...change,
  }) as HoldingWithProduct;

/** What the edit form sends after `typed` was changed. */
function edit(holding: HoldingWithProduct, typed: Partial<HoldingFormValues>) {
  const before = formValuesOf(holding);
  const values = { ...before, ...typed };
  const parsed = parseHoldingForm(values, before);
  if (!parsed.ok) throw new Error(`${parsed.error.field}: ${parsed.error.message}`);
  return changedFields(values, before, parsed.value, holding);
}

it("sends only what was changed", () => {
  expect(edit(stored(), {})).toBeNull();
  expect(edit(stored(), { notes: "shelf 4" })).toEqual({ notes: "shelf 4" });
  expect(edit(stored(), { notes: " " })).toEqual({ notes: null });
  expect(edit(stored(), { quantity: "9" })).toEqual({ quantity: 9 });
  expect(edit(stored(), { date: "2026-02-01" })).toEqual({ purchase_date: "2026-02-01" });
  expect(edit(stored(), { price: "40" })).toEqual({ purchase_currency: "USD", purchase_price_usd: 40 });
});

it("shows every decimal of a stored price", () => {
  expect(formValuesOf(stored()).price).toBe("33.3333");
  expect(formValuesOf(stored({ purchase_price_usd: 12.5 })).price).toBe("12.50");
  expect(formValuesOf(stored({ purchase_price_usd: 0.1 + 0.2 })).price).toBe("0.3");
});

it("corrects the currency without touching the number", () => {
  expect(edit(stored(), { currency: "CAD" })).toEqual({ purchase_currency: "CAD", purchase_price_native: 33.3333 });
  const cad = stored({ purchase_currency: "CAD", purchase_price_native: 129.99, purchase_price_usd: 93.6 });
  expect(formValuesOf(cad)).toMatchObject({ price: "129.99", currency: "CAD" });
  expect(edit(cad, { price: "130" })).toEqual({ purchase_currency: "CAD", purchase_price_native: 130 });
});

it("lets a holding with an impossible date be edited, and its date only be corrected", () => {
  const old = stored({ purchase_date: "0026-01-15" });
  expect(dateLimits("0026-01-15").min).toBeUndefined();
  expect(edit(old, { quantity: "4" })).toEqual({ quantity: 4 });
  expect(edit(old, { date: "2026-01-15" })).toEqual({ purchase_date: "2026-01-15" });
  expect(() => edit(old, { date: "0026-01-16" })).toThrow("between 1996 and today");
  expect(dateLimits("2999-01-01").max).toBe("2999-01-01");
});

it.each([
  [{ quantity: "" }, "quantity: Quantity must be a whole number between 1 and 100,000"],
  [{ quantity: "1.5" }, "Quantity must be"],
  [{ price: "" }, /^price: .*Use 0 for a gift/],
  [{ price: "." }, "Use 0 for a gift"],
  [{ price: "-1" }, "an amount such as 129.99"],
  [{ price: "1.234,56" }, "an amount such as 129.99"],
  [{ price: "1000001" }, "Purchase price must be between"],
  [{ price: "C$45" }, 'price: The price is set to USD. Enter it in USD, or choose CAD next to "Paid in".'],
  [{ notes: "x".repeat(1001) }, /^notes: .*yours has 1,001/],
  [{ date: "2999-01-01" }, "date: "],
])("refuses %p", (typed, message) => {
  expect(() => edit(stored(), typed)).toThrow(message);
});

it.each([
  ["129,99", 129.99],
  ["1 234,50", 1234.5],
  ["1,234.50", 1234.5],
  ["$45", 45],
  ["12.3456", 12.3456],
  ["0", 0],
])("reads the price %p", (price, amount) => {
  expect(typedPrice({ price, currency: "CAD" })).toBe(amount);
  expect(edit(stored(), { price })).toEqual({ purchase_currency: "USD", purchase_price_usd: amount });
});

it("forgets an error once its field is changed", () => {
  const error = { field: "price", message: "x" } as const;
  expect(withoutCorrected(error, { quantity: "2" })).toBe(error);
  expect(withoutCorrected(error, { price: "2" })).toBeNull();
  expect(withoutCorrected(error, { currency: "USD" })).toBeNull();
  const failure = { field: null, message: "x" };
  expect(withoutCorrected(failure, { price: "2" })).toBe(failure);
});
