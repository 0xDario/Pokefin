import { convertAmount, type Currency } from "../../lib/currency";
import { formatInteger, formatMoney } from "../../lib/format";
import { amountDigits } from "../../lib/typedAmount";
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
  /** When that version was saved, as the server says it. Absent: not saved, or not known. */
  updatedAt?: string;
  /** contentOf() what was sent since then. No answer came, so the account may have it. */
  sent?: string[];
}

const NO_AMOUNT: TypedAmount = { text: "", currency: "CAD" };

/**
 * What an amount field holds, rounded to cents. 0 when it is empty, null when
 * it is not an amount in the field's currency (lib/typedAmount.ts).
 */
export function parseAmount(text: string, currency: Currency): number | null {
  const digits = amountDigits(text, currency);
  return digits === null ? null : Math.round(Number(digits) * 100) / 100;
}

/** The field shows an error for it. As an amount it would count as zero. */
export const isRefused = (typed: TypedAmount): boolean =>
  parseAmount(typed.text, typed.currency) === null;

const amountOf = (typed: TypedAmount): number => parseAmount(typed.text, typed.currency) ?? 0;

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

/** The amount in `currency`. null when that takes an exchange rate we do not have: it is not zero. */
export function shownAmount(
  typed: TypedAmount,
  currency: Currency,
  rate: number | null
): number | null {
  return convertAmount(amountOf(typed), typed.currency, currency, rate);
}

/** An amount as it was typed, for a text: "US$50.00". */
export const typedMoney = (typed: TypedAmount): string =>
  formatMoney(amountOf(typed), typed.currency);

/**
 * The form in another currency. Without a rate, amounts stay in the currency
 * they are shown in: relabelling them would change what the box costs.
 */
export function withCurrency(form: RecipeForm, next: Currency, rate: number | null): RecipeForm {
  const isEmpty = ({ promo, retail }: Pick<RecipeForm, "promo" | "retail">) =>
    amountOf(promo) === 0 && amountOf(retail) === 0;
  if (rate === null && !isEmpty(form)) return form;
  // What is no amount yet has no value to convert. "US$45" becomes one in a USD field.
  const moved = (typed: TypedAmount): TypedAmount =>
    typed.currency !== next && isRefused(typed)
      ? { ...typed, currency: next }
      : typed;
  const promo = moved(form.promo);
  const retail = moved(form.retail);
  const amountsCurrency = isEmpty({ promo, retail }) ? null : next;
  return promo === form.promo && retail === form.retail && amountsCurrency === form.amountsCurrency
    ? form
    : { ...form, promo, retail, amountsCurrency };
}

/** Compares equal for two forms that would save the same recipe. */
export function contentOf(form: Pick<RecipeForm, "name" | "packs" | "promo" | "retail">): string {
  const amount = (typed: TypedAmount) => {
    const value = parseAmount(typed.text, typed.currency);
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

/**
 * Whether the recipe would be lost with the page: it was changed, or it was
 * sent to be saved and no answer has come yet.
 */
export const isUnsaved = (form: RecipeForm): boolean => isEdited(form) || isUnconfirmed(form);

export const isUnconfirmed = (form: RecipeForm): boolean =>
  form.saveKey !== undefined && form.id === undefined;

/** What is changed and saved as one. The two amounts share a currency. */
export type RecipePart = "name" | "packs" | "amounts";
const PARTS: readonly RecipePart[] = ["name", "packs", "amounts"];

/** contentOf(), part by part. Of "" no part equals anything. */
function partsOf(content: string): Partial<Record<RecipePart, string>> {
  let fields: unknown;
  try {
    fields = JSON.parse(content);
  } catch {
    return {};
  }
  if (!Array.isArray(fields)) return {};
  const [name, packs, promo, retail] = fields as unknown[];
  return {
    name: JSON.stringify(name),
    packs: JSON.stringify(packs),
    amounts: JSON.stringify([promo, retail]),
  };
}

/** The parts that differ from the version the form started from. */
export function changedParts(form: RecipeForm): RecipePart[] {
  const now = partsOf(contentOf(form));
  const before = partsOf(form.baseline);
  return PARTS.filter((part) => now[part] !== before[part]);
}

/**
 * `form` on top of `recipe`, the version that is in the account now. The parts
 * that the visitor has not changed since `base` come from it. `clashes` are the
 * parts that were changed in both, in different ways: the form's are kept, and
 * only the visitor knows whether that is right.
 */
export function rebase(
  form: RecipeForm,
  recipe: BoxRecipe,
  base = form.baseline
): { form: RecipeForm; clashes: RecipePart[] } {
  const theirs = formFromRecipe(recipe);
  const [mineNow, before, theirsNow] = [contentOf(form), base, theirs.baseline].map(partsOf);
  const sent = (form.sent ?? []).map(partsOf);
  const lastSent = sent.at(-1);
  const next: RecipeForm = {
    ...form,
    id: theirs.id,
    shareCode: theirs.shareCode,
    updatedAt: theirs.updatedAt,
    baseline: theirs.baseline,
    // Sent for an older version than this one, so it can no longer be written.
    sent: undefined,
  };
  const clashes: RecipePart[] = [];
  for (const part of PARTS) {
    // Equal: the form keeps its own, as it was typed.
    if (mineNow[part] === theirsNow[part]) continue;
    // Put back to what it was after a save without an answer is a change, too.
    if (mineNow[part] !== before[part] || (lastSent && mineNow[part] !== lastSent[part])) {
      const isNews =
        theirsNow[part] !== before[part] && !sent.some((past) => past[part] === theirsNow[part]);
      if (isNews) clashes.push(part);
    } else if (part === "name") next.name = theirs.name;
    else if (part === "packs") next.packs = theirs.packs;
    else {
      next.promo = theirs.promo;
      next.retail = theirs.retail;
      next.amountsCurrency = theirs.amountsCurrency;
    }
  }
  return { form: next, clashes };
}

/** Whether `recipe` was saved after the version that the form started from. */
export function isNewer(recipe: BoxRecipe, form: RecipeForm): boolean {
  if (!recipe.updatedAt) return false;
  return !form.updatedAt || Date.parse(recipe.updatedAt) > Date.parse(form.updatedAt);
}

/** What the server has stored, and contentOf() the form when it was sent. */
export type SavedVersion = { recipe: BoxRecipe; sent: string };

/**
 * Only what was sent is saved: the visitor can have typed on meanwhile. When
 * the saved version has something else there, from another device, the form does
 * not go on from it. The page then asks, as after any other change elsewhere.
 */
export function withSaved(form: RecipeForm, { recipe, sent }: SavedVersion): RecipeForm {
  // Amounts in two currencies are stored in one. What replaced them since is compared with that.
  const isRetyped = partsOf(contentOf(form)).amounts !== partsOf(sent).amounts;
  const base = isRetyped ? (form.sent?.at(-1) ?? sent) : sent;
  const typedOn = { ...form, sent: undefined };
  const { form: next, clashes } = rebase(typedOn, recipe, base);
  if (clashes.length === 0) return next;
  const { id, shareCode } = next;
  return { ...typedOn, id, shareCode, baseline: base, updatedAt: undefined };
}

/** `form` when it is sent to be saved, as `recipe` on its own: until the answer comes, both can be true. */
export const asSent = (form: RecipeForm, saveKey: string, recipe: BoxRecipe): RecipeForm => ({
  ...form,
  saveKey,
  sent: [...(form.sent ?? []), formFromRecipe(recipe).baseline].slice(-5),
});

/** `form` as a recipe that was never saved: the saved one is gone. */
export const asNew = (form: RecipeForm): RecipeForm => ({
  ...form,
  id: undefined,
  shareCode: null,
  saveKey: undefined,
  baseline: "",
  updatedAt: undefined,
  sent: undefined,
});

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
    updatedAt: recipe.updatedAt,
    baseline: "",
  });
}

/**
 * What to save. A recipe has one currency: the one its amounts were typed in,
 * so that a look in the other one changes nothing, or `shown` when they differ.
 * null when they differ and there is no rate to convert them with.
 */
export function recipeFromForm(
  form: RecipeForm,
  shown: Currency,
  rate: number | null
): BoxRecipe | null {
  const { promo, retail } = form;
  let currency = shown;
  if (amountOf(retail) === 0 || amountOf(promo) === 0) {
    if (amountOf(retail) !== 0) currency = retail.currency;
    else if (amountOf(promo) !== 0) currency = promo.currency;
  } else if (promo.currency === retail.currency) {
    currency = retail.currency;
  }
  const retailPrice = shownAmount(retail, currency, rate);
  const promoValue = shownAmount(promo, currency, rate);
  if (retailPrice === null || promoValue === null) return null;
  return {
    id: form.id,
    updatedAt: form.updatedAt,
    name: form.name.trim(),
    retailPrice,
    promoValue,
    packs: form.packs,
    currency,
  };
}

/** Why the form cannot be saved as it is, or null. `recipe` is recipeFromForm()'s. */
export function formProblem(form: RecipeForm, recipe: BoxRecipe | null): string | null {
  // Code points, like the database counts them.
  const nameLength = Array.from(form.name.trim()).length;
  if (nameLength < 1 || nameLength > RECIPE_NAME_MAX_LEN) {
    return `Give your recipe a name of 1 to ${RECIPE_NAME_MAX_LEN} characters.`;
  }
  if (form.packs.length === 0) return "Add at least one booster pack before you save.";
  if (form.packs.length > RECIPE_PACKS_MAX) {
    return `A recipe can hold up to ${RECIPE_PACKS_MAX} different sets. Remove ${form.packs.length - RECIPE_PACKS_MAX} to save it.`;
  }
  if (recipe === null) {
    return "We could not get the exchange rate, so amounts in two currencies cannot be saved together. Enter both in the same currency, or try again later.";
  }
  if (isRefused(form.retail) || recipe.retailPrice > PRICE_MAX) {
    return `Enter a retail price between 0 and ${formatInteger(PRICE_MAX)}.`;
  }
  if (isRefused(form.promo) || recipe.promoValue > PRICE_MAX) {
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
