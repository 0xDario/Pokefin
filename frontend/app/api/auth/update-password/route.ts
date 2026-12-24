import { NextRequest, NextResponse } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { authMessage, mapAuthError } from "../../../lib/authErrors";
import { passwordProblem } from "../../../lib/validation";

/**
 * Server-side password update. Requires an active session cookie.
 * Supabase will rotate the refresh token on success and the new
 * HttpOnly cookie lands via the hardened setAll path.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 2048);
  if (tooLarge) return tooLarge;

  let body: { password?: unknown; currentPassword?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  // A JSON body of `null` parses fine; without this guard `body.password`
  // throws and the route answers a bare 500.
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (!password) {
    return NextResponse.json({ error: "Password is required" }, { status: 400 });
  }
  if (passwordProblem(password)) {
    const m = authMessage("weakPassword", 400);
    return NextResponse.json(m.body, { status: m.status });
  }
  // F078: /account sends the current password; the recovery flow
  // (/auth/reset-password) does not. GoTrue verifies it when "require
  // current password" is enabled and skips the check for recovery
  // sessions itself, so the route only forwards it.
  const currentPassword =
    typeof body.currentPassword === "string" ? body.currentPassword : "";

  const supabase = await createRouteSupabaseClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    const m = authMessage("sessionExpired", 401);
    return NextResponse.json(m.body, { status: m.status });
  }

  const { error } = await supabase.auth.updateUser(
    currentPassword ? { password, current_password: currentPassword } : { password }
  );
  if (error) {
    logSupabaseError("update_password_failed", error);
    const mapped = mapAuthError(error, "update_password");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }

  return NextResponse.json({ ok: true });
}
