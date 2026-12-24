import { convertAmount, type Currency } from "../../lib/currency";
import { formatInteger } from "../../lib/format";
import {
  PRICE_MAX,
  QUANTITY_MAX,
  RECIPE_NAME_MAX_LEN,
  RECIPE_PACKS_MAX,
} from "../../lib/validation";
import type { BoxRecipe, PackEntry } from "./types";

/**
 * An amount exactly as the visitor typed it, and the currency it was typed in.
 * Switching the currency converts what is shown and never this, so switching
 * back shows the typed text again and not one that was rounded twice.
 */
export interface TypedAmount {
  text: string;
  currency: Currency;
}

/** Everything the calculator's form holds. */
export interface RecipeForm {
  name: string;
  packs: PackEntry[];
  promo: TypedAmount;
  retail: TypedAmount;
  /**
   * The currency the two amounts are shown in. null until there are amounts:
   * the page then follows the currency of the site.
   */
  amountsCurrency: Currency | null;
  /** The visitor's saved recipe that is open. undefined: not saved yet. */
  id?: number;
  shareCode: string | null;
  /** Names this recipe's first save, so that trying again makes no copy. */
  saveKey?: string;
  /** contentOf() the version that is saved, or that the form started from. */
  baseline: string;
}

const NO_AMOUNT: TypedAmount = { text: "", currency: "CAD" };

/**
 * What an amount field holds, rounded to cents. 0 when it is empty, null when
 * it is not an amount. Takes what people type or paste in Canada: "45.99",
 * "45,99", "1,234.50", "1 234,50", "$45" and "C$45".
 */
export function parseAmount(text: string): number | null {
  let value = text.replace(/\s/g, "").replace(/^(?:US|CA?)?\$|\$$/i, "");
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(value)) value = value.replace(/,/g, "");
  else if (/^\d*,\d{0,2}$/.test(value)) value = value.replace(",", ".");
  if (value === "" || value === ".") return 0;
  if (!/^\d*\.?\d*$/.test(value)) return null;
  return Math.round(Number(value) * 100) / 100;
}

const amountOf = (typed: TypedAmount): number => parseAmount(typed.text) ?? 0;

/** A stored amount as text for its field. */
function amountText(amount: number): string {
  if (amount === 0) return "";
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

/** What the field shows while the form is in `currency`. */
export function shownText(typed: TypedAmount, currency: Currency, rate: number | null): string {
  const amount = amountOf(typed);
  if (typed.currency === currency || amount === 0) return typed.text;
  const converted = convertAmount(amount, typed.currency, currency, rate);
  return converted === null ? "" : amountText(converted);
}

/** The amount in `currency`, for the calculation. */
export function shownAmount(typed: TypedAmount, currency: Currency, rate: number | null): number {
  return convertAmount(amountOf(typed), typed.currency, currency, rate) ?? 0;
}

/**
 * The form in another currency. Without a rate, amounts stay in the currency
 * they are shown in: relabelling them would change what the box costs.
 */
export function withCurrency(form: RecipeForm, next: Currency, rate: number | null): RecipeForm {
  const amountsCurrency =
    amountOf(form.promo) === 0 && amountOf(form.retail) === 0
      ? null
      : rate === null
        ? form.amountsCurrency
        : next;
  return amountsCurrency === form.amountsCurrency ? form : { ...form, amountsCurrency };
}

/** Compares equal for two forms that would save the same recipe. */
function contentOf(form: Pick<RecipeForm, "name" | "packs" | "promo" | "retail">): string {
  const amount = (typed: TypedAmount) => {
    const value = parseAmount(typed.text);
    return value === 0 ? 0 : [value ?? typed.text, typed.currency];
  };
  return JSON.stringify([
    form.name.trim(),
    form.packs.map((pack) => [pack.setId, pack.quantity]),
    amount(form.promo),
    amount(form.retail),
  ]);
}

export const isEdited = (form: RecipeForm): boolean => contentOf(form) !== form.baseline;

/** `form`, with what it holds now as its saved version. */
export const asSaved = (form: RecipeForm): RecipeForm => ({ ...form, baseline: contentOf(form) });

export const EMPTY_FORM: RecipeForm = asSaved({
  name: "My Collection Box",
  packs: [],
  promo: NO_AMOUNT,
  retail: NO_AMOUNT,
  amountsCurrency: null,
  shareCode: null,
  baseline: "",
});

/** A saved or shared recipe with amounts opens in the currency they were saved in (review F059). */
export function formFromRecipe(recipe: BoxRecipe): RecipeForm {
  return asSaved({
    name: recipe.name,
    packs: recipe.packs,
    promo: { text: amountText(recipe.promoValue), currency: recipe.currency },
    retail: { text: amountText(recipe.retailPrice), currency: recipe.currency },
    amountsCurrency:
      recipe.retailPrice === 0 && recipe.promoValue === 0 ? null : recipe.currency,
    id: recipe.id,
    shareCode: recipe.shareCode ?? null,
    baseline: "",
  });
}

/**
 * What to save. A recipe has one currency: the one its amounts were typed in,
 * so that a look in the other one changes nothing, or `shown` when they differ.
 */
export function recipeFromForm(
  form: RecipeForm,
  shown: Currency,
  rate: number | null
): BoxRecipe {
  const { promo, retail } = form;
  let currency = shown;
  if (amountOf(retail) === 0 || amountOf(promo) === 0) {
    if (amountOf(retail) !== 0) currency = retail.currency;
    else if (amountOf(promo) !== 0) currency = promo.currency;
  } else if (promo.currency === retail.currency) {
    currency = retail.currency;
  }
  return {
    id: form.id,
    name: form.name.trim(),
    retailPrice: shownAmount(retail, currency, rate),
    promoValue: shownAmount(promo, currency, rate),
    packs: form.packs,
    currency,
  };
}

/** Why the form cannot be saved as it is, or null. */
export function formProblem(form: RecipeForm, recipe: BoxRecipe): string | null {
  // Code points, like the database counts them.
  const nameLength = Array.from(recipe.name).length;
  if (nameLength < 1 || nameLength > RECIPE_NAME_MAX_LEN) {
    return `Give your recipe a name of 1 to ${RECIPE_NAME_MAX_LEN} characters.`;
  }
  if (form.packs.length === 0) return "Add at least one booster pack before you save.";
  if (form.packs.length > RECIPE_PACKS_MAX) {
    return `A recipe can hold up to ${RECIPE_PACKS_MAX} different sets. Remove ${form.packs.length - RECIPE_PACKS_MAX} to save it.`;
  }
  if (parseAmount(form.retail.text) === null || recipe.retailPrice > PRICE_MAX) {
    return `Enter a retail price between 0 and ${formatInteger(PRICE_MAX)}.`;
  }
  if (parseAmount(form.promo.text) === null || recipe.promoValue > PRICE_MAX) {
    return `Enter a promo value between 0 and ${formatInteger(PRICE_MAX)}.`;
  }
  return null;
}

/** The quantity a field stands for: at least 1, and no more than can be saved. */
export function parseQuantity(text: string): number {
  const value = Math.trunc(Number(text));
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.min(value, QUANTITY_MAX);
}
