/**
 * Box recipe shapes and write validation, shared by the /api/box-recipes
 * route handlers (server) and useBoxRecipes (client). Keep this module free
 * of Supabase clients and server-only imports so both sides can load it.
 *
 * The bounds mirror the CHECK constraints in migrations 0008 and
 * 0026_box_recipes_sharing_and_currency.sql; the database stays the authority.
 */
import {
  PRICE_MAX,
  QUANTITY_MAX,
  RECIPE_NAME_MAX_LEN,
  RECIPE_PACKS_MAX,
  isFiniteInRange,
} from "./validation";

export type RecipeCurrency = "USD" | "CAD";
export const RECIPE_CURRENCIES: readonly RecipeCurrency[] = ["USD", "CAD"];

/** Every column the calculator reads, and nothing else (review F149). */
export const BOX_RECIPE_COLUMNS =
  "id, name, retail_price, promo_value, packs, currency, share_code, is_public, created_at, updated_at";

/** Recipes per answer of GET /api/box-recipes; "Load more" asks for the next ones. */
export const BOX_RECIPES_LIST_LIMIT = 100;

/** Mirrors CHECK box_recipes_share_code_format (review F131). */
export const SHARE_CODE_RE = /^[0-9a-f]{32}$/;

export interface DbPack {
  set_id: number;
  quantity: number;
}

/** One row as GET/POST/PATCH /api/box-recipes return it. */
export interface BoxRecipeRow {
  id: number;
  name: string;
  retail_price: number;
  promo_value: number;
  packs: unknown;
  currency: RecipeCurrency;
  share_code: string | null;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

/** The answer of GET /api/box-recipes, most recently updated first. */
export interface RecipePage {
  recipes: BoxRecipeRow[];
  /** How many older recipes come after these. */
  remaining: number;
}

/** What the get_shared_recipe RPC returns: no id, no owner, no share code. */
export interface SharedRecipeRow {
  name: string;
  retail_price: number;
  promo_value: number;
  packs: unknown;
  currency: RecipeCurrency;
}

/** JSON body accepted by POST /api/box-recipes and PATCH /api/box-recipes/[id]. */
export interface RecipeWriteBody {
  name?: string;
  retailPrice?: number;
  promoValue?: number;
  packs?: { setId: number; quantity: number }[];
  currency?: RecipeCurrency;
  isPublic?: boolean;
  /**
   * POST only: names this recipe, whatever the number of attempts it takes to
   * save it. A second POST with the same key updates the first one's recipe
   * instead of adding a copy (migration 0050).
   */
  idempotencyKey?: string;
  /**
   * POST only: the code of the share link that this recipe started from. When
   * the caller owns that recipe, no copy is made: the answer is 409 with
   * RECIPE_CHANGED_CODE and that recipe.
   */
  sharedCode?: string;
  /**
   * The updated_at of the version that this changes; null when the page does
   * not know it. A recipe that has changed since stays as it is, and the answer
   * is 409 with RECIPE_CHANGED_CODE and that recipe. Absent, from a page loaded
   * before versions were sent: the change is made whatever the version.
   */
  updatedAt?: string | null;
}

/** `code` of a 409: somebody else changed the recipe. The body has it as `recipe`. */
export const RECIPE_CHANGED_CODE = "recipeChanged";

/**
 * Column values a route may write. share_code, user_id, id and the
 * timestamps are deliberately absent: the trigger owns share_code and the
 * route sets user_id / updated_at itself.
 */
export interface RecipeDbWrite {
  name?: string;
  retail_price?: number;
  promo_value?: number;
  packs?: DbPack[];
  currency?: RecipeCurrency;
  is_public?: boolean;
}

export type RecipeWriteResult =
  | { ok: true; value: RecipeDbWrite }
  | { ok: false; error: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parsePacks(raw: unknown): DbPack[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > RECIPE_PACKS_MAX) {
    return null;
  }
  const out: DbPack[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return null;
    const { setId, quantity } = item;
    if (typeof setId !== "number" || !Number.isInteger(setId) || setId <= 0) {
      return null;
    }
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > QUANTITY_MAX
    ) {
      return null;
    }
    out.push({ set_id: setId, quantity });
  }
  return out;
}

/**
 * Validate a recipe write body.
 * - "create": name, retailPrice, promoValue, packs and currency are required;
 *   isPublic defaults to false.
 * - "update": any non-empty subset. A field that is absent is not written, so
 *   saving the form (which never sends isPublic) cannot un-share a recipe
 *   (review F055).
 * Unknown keys are ignored, never forwarded.
 */
export function parseRecipeWrite(
  body: unknown,
  mode: "create" | "update"
): RecipeWriteResult {
  if (!isPlainObject(body)) return { ok: false, error: "Invalid body" };
  const value: RecipeDbWrite = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string") return { ok: false, error: "Invalid name" };
    const name = body.name.trim();
    // Code points, like Postgres char_length(), not UTF-16 units.
    const length = Array.from(name).length;
    if (length < 1 || length > RECIPE_NAME_MAX_LEN) {
      return {
        ok: false,
        error: `Recipe name must be 1-${RECIPE_NAME_MAX_LEN} characters`,
      };
    }
    value.name = name;
  }

  if (body.retailPrice !== undefined) {
    if (!isFiniteInRange(body.retailPrice, 0, PRICE_MAX)) {
      return { ok: false, error: "Invalid retail price" };
    }
    value.retail_price = body.retailPrice;
  }

  if (body.promoValue !== undefined) {
    if (!isFiniteInRange(body.promoValue, 0, PRICE_MAX)) {
      return { ok: false, error: "Invalid promo value" };
    }
    value.promo_value = body.promoValue;
  }

  if (body.packs !== undefined) {
    const packs = parsePacks(body.packs);
    if (!packs) {
      return {
        ok: false,
        error: `Recipe must have 1-${RECIPE_PACKS_MAX} valid pack types`,
      };
    }
    value.packs = packs;
  }

  if (body.currency !== undefined) {
    if (!RECIPE_CURRENCIES.includes(body.currency as RecipeCurrency)) {
      return { ok: false, error: "Invalid currency" };
    }
    value.currency = body.currency as RecipeCurrency;
  }

  if (body.isPublic !== undefined) {
    if (typeof body.isPublic !== "boolean") {
      return { ok: false, error: "Invalid visibility" };
    }
    value.is_public = body.isPublic;
  }

  if (mode === "create") {
    if (
      value.name === undefined ||
      value.retail_price === undefined ||
      value.promo_value === undefined ||
      value.packs === undefined ||
      value.currency === undefined
    ) {
      return { ok: false, error: "Missing recipe fields" };
    }
    if (value.is_public === undefined) value.is_public = false;
  } else if (Object.keys(value).length === 0) {
    return { ok: false, error: "Nothing to update" };
  }

  return { ok: true, value };
}

/** The [id] route segment as a positive safe integer, or null. */
export function parseRecipeId(raw: string): number | null {
  if (!/^[1-9]\d{0,15}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isIdempotencyKey = (value: unknown): value is string =>
  typeof value === "string" && UUID_RE.test(value);

/** The key of a POST body. Optional: null when absent, undefined when malformed. */
export function parseIdempotencyKey(body: unknown): string | null | undefined {
  const key = isPlainObject(body) ? body.idempotencyKey : undefined;
  if (key === undefined) return null;
  return isIdempotencyKey(key) ? key : undefined;
}

/** The share code of a POST body. null when absent, or when no recipe can have it. */
export function parseSharedCode(body: unknown): string | null {
  const code = isPlainObject(body) ? body.sharedCode : undefined;
  return typeof code === "string" && SHARE_CODE_RE.test(code) ? code : null;
}

/** Where a page of the list ends: the last recipe on it. */
export interface RecipeCursor {
  updatedAt: string;
  id: number;
}

/** The query string that asks for the recipes after `last`. */
export function recipeCursorQuery(last: { updated_at: string; id: number }): string {
  return new URLSearchParams({ before: last.updated_at, beforeId: String(last.id) }).toString();
}

// Exactly what PostgREST prints for a timestamptz. It goes into a filter
// string, so nothing else may pass.
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

/** The version a change was made to (see RecipeWriteBody). "invalid" when malformed. */
export function parseSeenVersion(body: unknown): string | null | undefined | "invalid" {
  const seen = isPlainObject(body) ? body.updatedAt : undefined;
  if (seen === undefined || seen === null) return seen;
  return typeof seen === "string" && TIMESTAMP_RE.test(seen) ? seen : "invalid";
}

/** The cursor of a list request: null for the first page, undefined when malformed. */
export function parseRecipeCursor(params: URLSearchParams): RecipeCursor | null | undefined {
  const updatedAt = params.get("before");
  const rawId = params.get("beforeId");
  if (updatedAt === null && rawId === null) return null;
  const id = parseRecipeId(rawId ?? "");
  if (id === null || !TIMESTAMP_RE.test(updatedAt ?? "")) return undefined;
  return { updatedAt: updatedAt as string, id };
}
