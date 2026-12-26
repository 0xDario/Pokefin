import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { jsonNoStore, requireRouteUser } from "../../../lib/routeAuth";
import {
  BOX_RECIPE_COLUMNS,
  parseRecipeId,
  parseRecipeWrite,
  parseSeenVersion,
} from "../../../lib/boxRecipes";
import { recipeChanged, recipeWriteFailed } from "../recipeErrors";

type RouteContext = { params: Promise<{ id: string }> };

const MAX_BODY_BYTES = 16 * 1024;
const NOT_FOUND = { error: "Recipe not found" };

/**
 * Partial update. Only the fields present in the body are written, so the
 * calculator's Save (which never sends isPublic) cannot un-share a recipe,
 * and "Make shareable" sends { isPublic } alone (review F055).
 * With `updatedAt`, only that version is changed; a newer one is the answer.
 */
export async function PATCH(req: NextRequest, { params }: RouteContext) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, MAX_BODY_BYTES);
  if (tooLarge) return tooLarge;

  const id = parseRecipeId((await params).id);
  if (id === null) return jsonNoStore(NOT_FOUND, 404);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonNoStore({ error: "Invalid body" }, 400);
  }
  const parsed = parseRecipeWrite(body, "update");
  if (!parsed.ok) return jsonNoStore({ error: parsed.error }, 400);
  const seen = parseSeenVersion(body);
  if (seen === "invalid") return jsonNoStore({ error: "Invalid version" }, 400);

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) return auth.response;

  if (seen !== null) {
    const change = supabase
      .from("box_recipes")
      .update({ ...parsed.value, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", auth.user.id);
    const { data, error } = await (seen === undefined ? change : change.eq("updated_at", seen))
      .select(BOX_RECIPE_COLUMNS)
      .maybeSingle();
    if (error) return recipeWriteFailed("recipe_update_failed", error);
    if (data) return jsonNoStore({ recipe: data });
  }
  if (seen !== undefined) {
    const { data: current, error } = await supabase
      .from("box_recipes")
      .select(BOX_RECIPE_COLUMNS)
      .eq("id", id)
      .eq("user_id", auth.user.id)
      .maybeSingle();
    if (error) return recipeWriteFailed("recipe_version_check_failed", error);
    if (current) return recipeChanged(current);
  }
  // RLS hides other users' rows, so "not yours" and "does not exist" are
  // both zero rows here, and both are a 404.
  return jsonNoStore(NOT_FOUND, 404);
}

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 1024);
  if (tooLarge) return tooLarge;

  const id = parseRecipeId((await params).id);
  if (id === null) return jsonNoStore(NOT_FOUND, 404);

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) return auth.response;

  const { data, error } = await supabase
    .from("box_recipes")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.user.id)
    .select("id");

  if (error) {
    logSupabaseError("recipe_delete_failed", error);
    return jsonNoStore({ error: "Could not delete recipe. Please try again." }, 500);
  }
  if (!data || data.length === 0) return jsonNoStore(NOT_FOUND, 404);
  return jsonNoStore({ ok: true });
}
