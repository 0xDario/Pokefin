import { NextRequest, NextResponse } from "next/server";
import {
  EMAIL_LINK_COOKIE,
  EMAIL_LINK_MAX_AGE_SECONDS,
  RECOVERY_COOKIE,
  RECOVERY_MAX_AGE_SECONDS,
} from "../../lib/authCookies";
import {
  EMAIL_LINK_PATH,
  RESET_PASSWORD_PATH,
  decodeEmailLink,
  encodeEmailLink,
  failedLinkPath,
  linkFailure,
} from "../../lib/authLinks";
import { hardenCookieOptions } from "../../lib/cookieOptions";
import { isAllowedOrigin } from "../../lib/csrf";
import { logSupabaseError } from "../../lib/logger";
import { createRequestSupabaseClient } from "../../lib/requestSupabase";

/**
 * Opens the links in the email templates under frontend/emails/. They carry a
 * token_hash, which works in any browser on any device: nothing has to be left
 * over from the browser that asked for the email.
 *
 * GET only keeps the token in a cookie and shows a button. Mail scanners and
 * link previews open every link, and would use the token up before the visitor
 * does. It also keeps the token out of the address bar, the history and the
 * page statistics. The button POSTs here, which uses the token.
 */
const seeOther = (request: NextRequest, path: string) =>
  NextResponse.redirect(new URL(path, request.url), 303);

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  const link = encodeEmailLink(params.get("type"), params.get("token_hash"));
  if (!link) {
    const type = params.get("type") === "recovery" ? "recovery" : "email";
    return seeOther(request, failedLinkPath(type, "invalid"));
  }
  const response = seeOther(request, EMAIL_LINK_PATH);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(EMAIL_LINK_COOKIE, link, {
    ...hardenCookieOptions({ path: "/auth" }),
    maxAge: EMAIL_LINK_MAX_AGE_SECONDS,
  });
  return response;
}

export async function POST(request: NextRequest) {
  // A plain form post: browsers send Origin with it, but no custom header.
  if (!isAllowedOrigin(request.headers.get("origin"))) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  // Without the cookie the page explains how to start again.
  const link = decodeEmailLink(request.cookies.get(EMAIL_LINK_COOKIE)?.value);
  if (!link) return seeOther(request, EMAIL_LINK_PATH);

  const { supabase, applyTo } = createRequestSupabaseClient(request);
  const { data, error } = await supabase.auth.verifyOtp({
    type: link.type,
    token_hash: link.tokenHash,
  });
  const failure = error ? linkFailure(error) : null;
  if (error) logSupabaseError("email_link_failed", error);
  // The token is still good, so the same button can be pressed again.
  if (failure === "unavailable") return seeOther(request, `${EMAIL_LINK_PATH}?error=unavailable`);

  const response = seeOther(
    request,
    failure
      ? failedLinkPath(link.type, failure)
      : link.type === "recovery"
        ? RESET_PASSWORD_PATH
        : "/"
  );
  response.cookies.set(EMAIL_LINK_COOKIE, "", { ...hardenCookieOptions({ path: "/auth" }), maxAge: 0 });
  if (!failure && link.type === "recovery" && data.user) {
    response.cookies.set(RECOVERY_COOKIE, data.user.id, {
      ...hardenCookieOptions(),
      maxAge: RECOVERY_MAX_AGE_SECONDS,
    });
  }
  return applyTo(response);
}
