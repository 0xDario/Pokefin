import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../lib/routeSupabase";
import {
  rejectIfBodyTooLarge,
  rejectIfCsrfFails,
  rejectIfNotAppRequest,
} from "../../lib/csrf";
import { logSupabaseError } from "../../lib/logger";
import { jsonNoStore, requireRouteUser } from "../../lib/routeAuth";
import {
  BOX_RECIPE_COLUMNS,
  BOX_RECIPES_LIST_LIMIT,
  parseIdempotencyKey,
  parseRecipeCursor,
  parseRecipeWrite,
} from "../../lib/boxRecipes";
import { recipeWriteFailed } from "./recipeErrors";

/** 50 packs plus a 200-character name is ~4 KB of JSON. */
const MAX_BODY_BYTES = 16 * 1024;

/**
 * The caller's saved box recipes, most recently updated first, read with the
 * cookie session. Replaces the browser-side supabase.from("box_recipes") query,
 * which ran as anon and was always rejected by RLS (review F001).
 * `?before=<updated_at>&beforeId=<id>` asks for the page after that recipe.
 *
 * GET uses the header-only gate: browsers omit Origin on same-origin GETs,
 * so rejectIfCsrfFails would refuse every legitimate load.
 */
export async function GET(req: NextRequest) {
  const forbidden = rejectIfNotAppRequest(req);
  if (forbidden) return forbidden;
  const cursor = parseRecipeCursor(req.nextUrl.searchParams);
  if (cursor === undefined) return jsonNoStore({ error: "Invalid cursor" }, 400);

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) return auth.response;

  let query = supabase
    .from("box_recipes")
    .select(BOX_RECIPE_COLUMNS, { count: "exact" })
    .eq("user_id", auth.user.id);
  if (cursor) {
    const at = `"${cursor.updatedAt}"`;
    query = query.or(`updated_at.lt.${at},and(updated_at.eq.${at},id.lt.${cursor.id})`);
  }
  const { data, count, error } = await query
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(BOX_RECIPES_LIST_LIMIT);

  if (error) {
    logSupabaseError("recipes_list_failed", error);
    return jsonNoStore({ error: "Could not load recipes." }, 500);
  }
  const recipes = data ?? [];
  // `count` is of every row the filters match, not of the rows sent.
  return jsonNoStore({ recipes, remaining: Math.max(0, (count ?? 0) - recipes.length) });
}

/** PostgREST and Postgres for "no such column": migration 0050 is not applied yet. */
const MISSING_COLUMN = new Set(["PGRST204", "42703"]);
/**
 * Answers that can mean "an earlier attempt was saved": the key is taken
 * (23505), or the account is full (54000, migration 0031), which is found out
 * first and can be because of that very recipe.
 */
const MAYBE_SAVED = new Set(["23505", "54000"]);

/**
 * Create a recipe. share_code is minted by the database trigger, never here.
 * With an idempotency key that is already used, an earlier attempt was saved
 * and only its answer got lost: that recipe gets the values sent now (200).
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, MAX_BODY_BYTES);
  if (tooLarge) return tooLarge;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ error: "Invalid body" }, 400);
  }
  const parsed = parseRecipeWrite(body, "create");
  if (!parsed.ok) return jsonNoStore({ error: parsed.error }, 400);
  const key = parseIdempotencyKey(body);
  if (key === undefined) return jsonNoStore({ error: "Invalid idempotency key" }, 400);

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) return auth.response;

  const recipe = { ...parsed.value, user_id: auth.user.id };
  const insert = (row: typeof recipe & { client_idempotency_key?: string }) =>
    supabase.from("box_recipes").insert(row).select(BOX_RECIPE_COLUMNS).single();

  let { data, error } = await insert(key ? { ...recipe, client_idempotency_key: key } : recipe);
  if (key && error && MISSING_COLUMN.has(error.code)) {
    ({ data, error } = await insert(recipe));
  }
  if (key && error && MAYBE_SAVED.has(error.code)) {
    // Sharing has its own request, so it is not touched here.
    const values = { ...parsed.value };
    delete values.is_public;
    const { data: existing, error: updateError } = await supabase
      .from("box_recipes")
      .update({ ...values, updated_at: new Date().toISOString() })
      .eq("user_id", auth.user.id)
      .eq("client_idempotency_key", key)
      .select(BOX_RECIPE_COLUMNS)
      .maybeSingle();
    if (existing) return jsonNoStore({ recipe: existing });
    return recipeWriteFailed("recipe_retry_failed", updateError ?? error);
  }

  if (error) return recipeWriteFailed("recipe_insert_failed", error);
  return jsonNoStore({ recipe: data }, 201);
}
