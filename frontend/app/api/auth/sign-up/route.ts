import { NextRequest, NextResponse } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { authMessage, mapAuthError, passwordRefusal } from "../../../lib/authErrors";
import { authCallbackUrl } from "../../../lib/siteUrl";
import { isValidUsername } from "../../../lib/validation";

/**
 * Server-side sign-up. The profile row is created by the
 * on_auth_user_created trigger reading raw_user_meta_data.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 4096);
  if (tooLarge) return tooLarge;

  let body: {
    email?: unknown;
    password?: unknown;
    username?: unknown;
    captchaToken?: unknown;
  } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  // A JSON body of `null` parses fine; without this guard `body.email`
  // throws and the route answers a bare 500.
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const captchaToken =
    typeof body.captchaToken === "string" ? body.captchaToken : "";

  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 }
    );
  }

  // Mirrors the profiles_username_format CHECK. Without this, a malformed
  // username fails inside the on_auth_user_created trigger and GoTrue
  // answers an opaque 500 (F132).
  if (!isValidUsername(username)) {
    const m = authMessage("invalidUsername", 400);
    return NextResponse.json(m.body, { status: m.status });
  }
  const refusal = passwordRefusal(password);
  if (refusal) return NextResponse.json(refusal.body, { status: refusal.status });
  if (!captchaToken) {
    const m = authMessage("captchaRequired", 400);
    return NextResponse.json(m.body, { status: m.status });
  }

  const supabase = await createRouteSupabaseClient();
  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      captchaToken,
      // Send the confirmation link through the server callback, which
      // reads the HttpOnly PKCE verifier this client just stored. Without
      // it the link falls back to the bare Site URL. The callback knows by
      // `next` that the link is one of ours, and for confirming an address.
      emailRedirectTo: authCallbackUrl("/"),
      data: { username },
    },
  });

  if (error) {
    logSupabaseError("sign_up_failed", error);
    const mapped = mapAuthError(error, "sign_up");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }

  // Never the returned user: for an address that already has an account it is a
  // made-up one that can be told from a real one.
  return NextResponse.json({ ok: true });
}
