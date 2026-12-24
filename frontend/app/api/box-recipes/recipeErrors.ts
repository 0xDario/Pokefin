import "server-only";

import { logSupabaseError } from "../../lib/logger";
import { jsonNoStore } from "../../lib/routeAuth";
import { RECIPES_FULL_MESSAGE, ROW_LIMIT_CODE } from "../../lib/rowLimits";

/**
 * Map a failed box_recipes INSERT/UPDATE to a fixed client message.
 * Never echo PostgREST's message: it can name tables and constraints.
 * 23514 is a CHECK violation (bounds in migrations 0008 and 0026), which
 * parseRecipeWrite should already have caught, so it is still a 400.
 */
export function recipeWriteFailed(
  label: string,
  error: { code?: string; message?: string; name?: string }
) {
  if (error.code === "23514") {
    return jsonNoStore({ error: "Invalid recipe" }, 400);
  }
  // `code` tells the page that this text is meant for the visitor.
  if (error.code === ROW_LIMIT_CODE) {
    return jsonNoStore({ error: RECIPES_FULL_MESSAGE, code: "recipeLimit" }, 400);
  }
  logSupabaseError(label, error);
  return jsonNoStore({ error: "Could not save recipe. Please try again." }, 500);
}
