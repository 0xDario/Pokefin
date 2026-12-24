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
  parseRecipeWrite,
} from "../../lib/boxRecipes";
import { recipeWriteFailed } from "./recipeErrors";

/** 50 packs plus a 200-character name is ~4 KB of JSON. */
const MAX_BODY_BYTES = 16 * 1024;

/**
 * The caller's saved box recipes, newest first, read with the cookie
 * session. Replaces the browser-side supabase.from("box_recipes") query,
 * which ran as anon and was always rejected by RLS (review F001).
 *
 * GET uses the header-only gate: browsers omit Origin on same-origin GETs,
 * so rejectIfCsrfFails would refuse every legitimate load.
 */
export async function GET(req: NextRequest) {
  const forbidden = rejectIfNotAppRequest(req);
  if (forbidden) return forbidden;

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase);
  if (auth.response) return auth.response;

  const { data, error } = await supabase
    .from("box_recipes")
    .select(BOX_RECIPE_COLUMNS)
    .eq("user_id", auth.user.id)
    .order("updated_at", { ascending: false })
    .limit(BOX_RECIPES_LIST_LIMIT);

  if (error) {
    logSupabaseError("recipes_list_failed", error);
    return jsonNoStore({ error: "Could not load recipes." }, 500);
  }
  return jsonNoStore({ recipes: data ?? [] });
}

/** Create a recipe. share_code is minted by the database trigger, never here. */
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

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase);
  if (auth.response) return auth.response;

  const { data, error } = await supabase
    .from("box_recipes")
    .insert({ ...parsed.value, user_id: auth.user.id })
    .select(BOX_RECIPE_COLUMNS)
    .single();

  if (error) return recipeWriteFailed("recipe_insert_failed", error);
  return jsonNoStore({ recipe: data }, 201);
}
