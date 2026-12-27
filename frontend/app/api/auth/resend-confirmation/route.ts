import { NextRequest, NextResponse } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { EMAIL_LIMIT_EVENT, authMessage, isEmailLimit, isSendingFailure, mapAuthError } from "../../../lib/authErrors";
import { authCallbackUrl } from "../../../lib/siteUrl";

const EMAIL_MAX_LENGTH = 254;

/**
 * Sends the confirmation email of a sign-up again. Answers the same for an
 * address that waits for confirmation, one that is confirmed and one we have
 * never seen.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 4096);
  if (tooLarge) return tooLarge;

  const body: { email?: unknown; captchaToken?: unknown } | null = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const captchaToken = typeof body.captchaToken === "string" ? body.captchaToken : "";
  if (!email || email.length > EMAIL_MAX_LENGTH || !email.includes("@")) {
    const m = authMessage("invalidEmail", 400);
    return NextResponse.json(m.body, { status: m.status });
  }
  if (!captchaToken) {
    const m = authMessage("captchaRequired", 400);
    return NextResponse.json(m.body, { status: m.status });
  }

  const supabase = await createRouteSupabaseClient();
  const { error } = await supabase.auth.resend({
    type: "signup",
    email,
    options: { captchaToken, emailRedirectTo: authCallbackUrl("/") },
  });
  if (error) {
    if (isEmailLimit(error)) {
      logSupabaseError(EMAIL_LIMIT_EVENT, error);
      return NextResponse.json({ ok: true });
    }
    logSupabaseError("resend_confirmation_failed", error);
    if (isSendingFailure(error)) return NextResponse.json({ ok: true });
    const mapped = mapAuthError(error, "forgot_password");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
  return NextResponse.json({ ok: true });
}
