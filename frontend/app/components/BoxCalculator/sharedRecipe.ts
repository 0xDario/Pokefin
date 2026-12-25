"use client";

import { getSupabaseOrNull } from "../../lib/supabaseLoader";
import { logSupabaseError } from "../../lib/logger";
import { SHARE_CODE_RE, type SharedRecipeRow } from "../../lib/boxRecipes";

/** "missing": no such recipe, or not shared. "failed": we could not find out. */
export type SharedRecipeAnswer =
  | { status: "found"; row: SharedRecipeRow }
  | { status: "missing" }
  | { status: "failed" };

/**
 * The only box-recipe read that stays on the anonymous browser client (loaded
 * lazily through lib/supabaseLoader).
 * get_shared_recipe is granted to anon on purpose (migrations 0005 and 0026)
 * so a logged-out visitor can open a share link. It returns one public row by
 * exact code and no owner id. Everything else about recipes goes through
 * /api/box-recipes (review F001).
 */
export async function fetchSharedRecipe(shareCode: string): Promise<SharedRecipeAnswer> {
  // Codes are 32 lowercase hex chars (CHECK box_recipes_share_code_format);
  // anything else cannot match, so skip the round trip.
  if (!SHARE_CODE_RE.test(shareCode)) return { status: "missing" };

  const supabase = await getSupabaseOrNull("shared_recipe_fetch_failed");
  if (!supabase) return { status: "failed" };

  const { data, error } = await supabase.rpc("get_shared_recipe", {
    p_share_code: shareCode,
  });
  if (error) {
    logSupabaseError("shared_recipe_fetch_failed", error);
    return { status: "failed" };
  }
  const row = (Array.isArray(data) ? data[0] : data) as SharedRecipeRow | null | undefined;
  return row ? { status: "found", row } : { status: "missing" };
}
