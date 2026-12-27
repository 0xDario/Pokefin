import { NextRequest, NextResponse } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { EMAIL_LIMIT_EVENT, authMessage, isEmailLimit, isSendingFailure, mapAuthError } from "../../../lib/authErrors";
import { authCallbackUrl } from "../../../lib/siteUrl";

const EMAIL_MAX_LENGTH = 254;

/**
 * Sends the password-recovery email. Server-side on purpose:
 * - the captcha token is required and forwarded to Supabase, which
 *   verifies it. The app never calls Turnstile siteverify itself because
 *   tokens are single use.
 * - redirectTo is fixed to <NEXT_PUBLIC_SITE_URL>/auth/callback?next=
 *   /auth/reset-password, so the link no longer depends on the dashboard
 *   Site URL or on a type=recovery parameter PKCE links never carry.
 * - createRouteSupabaseClient stores the PKCE verifier in an HttpOnly
 *   cookie that /auth/callback reads when the link is opened in the same
 *   browser. With the email templates from frontend/emails/ the link goes to
 *   /auth/confirm instead, which needs no cookie and works on any device.
 * It answers the same whether or not the address has an account.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 4096);
  if (tooLarge) return tooLarge;

  let body: { email?: unknown; captchaToken?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim() : "";
  const captchaToken =
    typeof body.captchaToken === "string" ? body.captchaToken : "";

  if (!email || email.length > EMAIL_MAX_LENGTH || !email.includes("@")) {
    const m = authMessage("invalidEmail", 400);
    return NextResponse.json(m.body, { status: m.status });
  }
  if (!captchaToken) {
    const m = authMessage("captchaRequired", 400);
    return NextResponse.json(m.body, { status: m.status });
  }

  const supabase = await createRouteSupabaseClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    captchaToken,
    redirectTo: authCallbackUrl("/auth/reset-password"),
  });

  if (error) {
    // The last link still works, unless it was used or comes from Supabase's
    // default template: this request then replaced the verifier that link needs.
    if (isEmailLimit(error)) {
      logSupabaseError(EMAIL_LIMIT_EVENT, error);
      return NextResponse.json({ ok: true });
    }
    logSupabaseError("forgot_password_failed", error);
    if (isSendingFailure(error)) return NextResponse.json({ ok: true });
    const mapped = mapAuthError(error, "forgot_password");
    return NextResponse.json(mapped.body, { status: mapped.status });
  }

  return NextResponse.json({ ok: true });
}
