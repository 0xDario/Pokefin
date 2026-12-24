import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../lib/csrf";
import { jsonNoStore as json, requireRouteUser } from "../../lib/routeAuth";
import { logSupabaseError } from "../../lib/logger";
import { USERNAME_FORMAT_MESSAGE, USERNAME_RE } from "../../lib/validation";

const UPDATE_FAILED = "Could not update username. Please try again.";

/**
 * Update the caller's username. Replaces the browser-side
 * supabase.from("profiles").update(...) that ran as anon and always failed
 * (review F001). Only `username` is accepted: profile rows are created by the
 * on_auth_user_created trigger and no other column is client-writable here.
 */
export async function PATCH(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 1024);
  if (tooLarge) return tooLarge;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid body" }, 400);
  }
  if (typeof body !== "object" || body === null) {
    return json({ error: "Invalid body" }, 400);
  }

  const raw = (body as { username?: unknown }).username;
  const username = typeof raw === "string" ? raw.trim() : "";
  if (!USERNAME_RE.test(username)) {
    return json({ error: USERNAME_FORMAT_MESSAGE }, 400);
  }

  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, req);
  if (auth.response) return auth.response;
  const { user } = auth;

  const { data, error } = await supabase
    .from("profiles")
    .update({ username })
    .eq("id", user.id)
    .select("id, username, email")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") return json({ error: "Username is taken" }, 409);
    if (error.code === "23514") return json({ error: USERNAME_FORMAT_MESSAGE }, 400);
    logSupabaseError("profile_update_failed", error);
    return json({ error: UPDATE_FAILED }, 500);
  }
  if (!data) {
    // No profiles row for this user (trigger never ran). Do not insert one
    // from here: row creation is the trigger's job (migration 0004, audit M-10).
    return json({ error: UPDATE_FAILED }, 404);
  }

  return json({ profile: data });
}
