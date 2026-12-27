/**
 * What a person types into a price field. Such a field is not type="number":
 * that one drops the comma of "45,99", which turns a French price into one that
 * is a hundred times higher, and changes its value when the page is scrolled.
 */
import type { Currency } from "./currency";

/** Whether the text names a currency that is not the field's: "US$45" in a CAD field. */
export const namesOtherCurrency = (text: string, currency: Currency): boolean =>
  (currency === "CAD" ? /^\s*US\s*\$/i : /^\s*CA?\s*\$/i).test(text);

/**
 * The amount as digits for Number(): "1 234,50" is "1234.50". "" when there is
 * no digit yet, null when it is not an amount in the field's currency. Takes
 * what people type or paste in Canada: "45.99", "45,99", "1,234.50",
 * "1 234,50", "$45" and "C$45".
 */
export function amountDigits(text: string, currency: Currency): string | null {
  if (namesOtherCurrency(text, currency)) return null;
  let value = text.replace(/\s/g, "").replace(/^(?:US|CA?)?\$|\$$/i, "");
  // No thousand starts with 0, so "0,125" has a decimal comma.
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/.test(value)) value = value.replace(/,/g, "");
  else if (/^(?:\d*,\d{0,2}|0,\d*)$/.test(value)) value = value.replace(",", ".");
  if (value === "" || value === ".") return "";
  return /^\d*\.?\d*$/.test(value) ? value : null;
}
