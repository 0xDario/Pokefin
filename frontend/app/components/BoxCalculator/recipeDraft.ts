import { isCurrency } from "../../lib/currency";
import { QUANTITY_MAX } from "../../lib/validation";
import type { RecipeForm, TypedAmount } from "./recipeForm";
import type { PackEntry } from "./types";

/**
 * The recipe a visitor is working on, kept in this browser while it has
 * unsaved changes. Signing up needs an email link that opens in a new tab, and
 * signing in leaves the page, so it cannot live in the page or in
 * sessionStorage.
 */
export interface RecipeDraft {
  form: RecipeForm;
  /** The account it was made in; null when nobody was signed in. */
  ownerId: string | null;
}

export const DRAFT_KEY = "pokefin.boxDraft";
/** Changes to a shared recipe. Apart, so that opening a link does not replace the visitor's own. */
export const SHARED_DRAFT_KEY = "pokefin.boxDraft.shared";
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const keyFor = (sharedCode: string | null) => (sharedCode ? SHARED_DRAFT_KEY : DRAFT_KEY);

export function writeDraft(sharedCode: string | null, draft: RecipeDraft): void {
  try {
    window.localStorage.setItem(
      keyFor(sharedCode),
      JSON.stringify({ ...draft, sharedCode, savedAt: Date.now() })
    );
  } catch {
    // Storage is blocked or full: the recipe lasts until this page closes.
  }
}

export function clearDraft(sharedCode: string | null): void {
  try {
    window.localStorage.removeItem(keyFor(sharedCode));
  } catch {
    // Nothing was kept either.
  }
}

/** The draft of this page, or null when there is none that can be used. */
export function readDraft(sharedCode: string | null): RecipeDraft | null {
  let raw: unknown;
  try {
    raw = JSON.parse(window.localStorage.getItem(keyFor(sharedCode)) ?? "null");
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.sharedCode !== sharedCode) return null;
  if (typeof raw.savedAt !== "number" || Date.now() - raw.savedAt > DRAFT_MAX_AGE_MS) return null;
  if (raw.ownerId !== null && typeof raw.ownerId !== "string") return null;
  const form = readForm(raw.form);
  return form && { form, ownerId: raw.ownerId };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWholeNumber = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;

// An older version of the site, or an extension, may have written it.
function readForm(raw: unknown): RecipeForm | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.baseline !== "string") {
    return null;
  }
  const promo = readAmount(raw.promo);
  const retail = readAmount(raw.retail);
  const packs = readPacks(raw.packs);
  if (!promo || !retail || !packs) return null;
  return {
    name: raw.name,
    packs,
    promo,
    retail,
    amountsCurrency: isCurrency(raw.amountsCurrency) ? raw.amountsCurrency : null,
    id: isWholeNumber(raw.id) ? raw.id : undefined,
    shareCode: typeof raw.shareCode === "string" ? raw.shareCode : null,
    baseline: raw.baseline,
  };
}

function readAmount(raw: unknown): TypedAmount | null {
  if (!isRecord(raw) || typeof raw.text !== "string" || !isCurrency(raw.currency)) return null;
  return { text: raw.text, currency: raw.currency };
}

function readPacks(raw: unknown): PackEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const packs: PackEntry[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !isWholeNumber(item.setId) ||
      !isWholeNumber(item.quantity, QUANTITY_MAX)
    ) {
      return null;
    }
    packs.push({ id: item.id, setId: item.setId, quantity: item.quantity });
  }
  return packs;
}
