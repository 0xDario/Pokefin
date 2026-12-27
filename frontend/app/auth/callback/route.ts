import { NextRequest, NextResponse } from "next/server";
import {
  CONFIRMED_COOKIE,
  CONFIRMED_COOKIE_PATH,
  CONFIRMED_MAX_AGE_SECONDS,
  RECOVERY_COOKIE,
  RECOVERY_MAX_AGE_SECONDS,
  RETURN_COOKIE,
} from "../../lib/authCookies";
import { askForPassword, isPasswordInDoubt, replacePassword } from "../../lib/authPassword";
import {
  RESET_PASSWORD_PATH,
  failedLinkPath,
  linkFailure,
  type EmailLinkType,
} from "../../lib/authLinks";
import { hardenCookieOptions } from "../../lib/cookieOptions";
import { safeNextPath, safeReturnToPath } from "../../lib/redirects";
import { createRequestSupabaseClient } from "../../lib/requestSupabase";

/**
 * Opens the links in Supabase's default emails: the auth service checks the
 * link and sends the visitor here with a code, which only the browser that
 * asked for the email can exchange for a session. Links from the templates in
 * frontend/emails/ go to /auth/confirm instead.
 */
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const rawNext = requestUrl.searchParams.get("next");
  const next = safeNextPath(rawNext);
  // Every link we ask for carries `next`. It is missing when Supabase refused
  // our address and sent the visitor to the bare Site URL.
  const type: EmailLinkType | null =
    next === RESET_PASSWORD_PATH ? "recovery" : rawNext ? "email" : null;
  const go = (path: string) => NextResponse.redirect(new URL(path, request.url));

  if (!code) {
    // GoTrue redirects here with ?error=...&error_code=... and no code when
    // the email link is expired or already used. Treat that like a failed
    // exchange instead of silently landing on `next`.
    if (!requestUrl.searchParams.has("error")) return go(next);
    const banned = requestUrl.searchParams.get("error_code") === "user_banned";
    return go(failedLinkPath(type, banned ? "suspended" : "invalid"));
  }

  // Cookies and no-cache headers set during the exchange are collected and
  // written onto whichever redirect we decide on below.
  const { supabase, applyTo } = createRequestSupabaseClient(request);
  const flowId = requestUrl.searchParams.get("sb_flow_id") ?? undefined;
  const { data, error } = await supabase.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined
  );
  if (error) return applyTo(go(failedLinkPath(type, linkFailure(error))));

  // auth-js returns redirectType ("recovery" when the verifier was stored by
  // the recovery-email request) but does not declare it in the type.
  const redirectType: unknown = "redirectType" in data ? data.redirectType : undefined;
  if (type !== "recovery" && redirectType !== "recovery") {
    if (data.user && isPasswordInDoubt(data.user, request)) {
      await replacePassword(supabase);
      const response = go(RESET_PASSWORD_PATH);
      askForPassword(response, data.user);
      return applyTo(response);
    }
    const response = go(next === "/" ? safeReturnToPath(request.cookies.get(RETURN_COOKIE)?.value) : next);
    response.cookies.set(RETURN_COOKIE, "", { ...hardenCookieOptions({ path: "/auth" }), maxAge: 0 });
    response.cookies.set(CONFIRMED_COOKIE, data.user?.id ?? "", {
      ...hardenCookieOptions({ path: CONFIRMED_COOKIE_PATH }),
      maxAge: CONFIRMED_MAX_AGE_SECONDS,
    });
    return applyTo(response);
  }

  const response = go(RESET_PASSWORD_PATH);
  response.cookies.set(RECOVERY_COOKIE, data.user?.id ?? "", {
    ...hardenCookieOptions(),
    maxAge: RECOVERY_MAX_AGE_SECONDS,
  });
  return applyTo(response);
}
