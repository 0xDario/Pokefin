import { NextRequest, NextResponse } from "next/server";
import {
  CONFIRMED_COOKIE,
  CONFIRMED_COOKIE_PATH,
  CONFIRMED_MAX_AGE_SECONDS,
  EMAIL_LINK_LIMIT,
  EMAIL_LINK_MAX_AGE_SECONDS,
  RECOVERY_COOKIE,
  RECOVERY_MAX_AGE_SECONDS,
  RETURN_COOKIE,
  emailLinkCookie,
  isEmailLinkCookie,
} from "../../lib/authCookies";
import { askForPassword, isPasswordInDoubt, replacePassword } from "../../lib/authPassword";
import {
  EMAIL_LINK_PATH,
  RESET_PASSWORD_PATH,
  decodeEmailLink,
  emailLinkId,
  encodeEmailLink,
  failedLinkPath,
  isEmailLinkId,
  linkFailure,
  openLinkPath,
} from "../../lib/authLinks";
import { hardenCookieOptions } from "../../lib/cookieOptions";
import { isAllowedOrigin, rejectIfBodyTooLarge } from "../../lib/csrf";
import { logSupabaseError } from "../../lib/logger";
import { safeReturnToPath } from "../../lib/redirects";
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
 *
 * A confirmation leads to the page where the visitor signed up, or first to the
 * form for a new password when somebody else may have set the one the account has.
 */
const seeOther = (request: NextRequest, path: string) =>
  NextResponse.redirect(new URL(path, request.url), 303);

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  const tokenHash = params.get("token_hash");
  const link = encodeEmailLink(params.get("type"), tokenHash);
  if (!link || !tokenHash) {
    const type = params.get("type") === "recovery" ? "recovery" : "email";
    return seeOther(request, failedLinkPath(type, "invalid"));
  }
  const id = emailLinkId(tokenHash);
  const response = seeOther(request, openLinkPath(id));
  response.headers.set("Cache-Control", "no-store");
  const others = request.cookies
    .getAll()
    .filter(({ name }) => isEmailLinkCookie(name) && name !== emailLinkCookie(id));
  if (others.length >= EMAIL_LINK_LIMIT) {
    for (const { name } of others) {
      response.cookies.set(name, "", { ...hardenCookieOptions({ path: "/auth" }), maxAge: 0 });
    }
  }
  response.cookies.set(emailLinkCookie(id), link, {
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
  const tooLarge = rejectIfBodyTooLarge(request, 1024);
  if (tooLarge) return tooLarge;
  // The form names its own link: another one may have been opened since.
  const id = await request.formData().then((form) => form.get("link"), () => null);
  const link = isEmailLinkId(id) ? decodeEmailLink(request.cookies.get(emailLinkCookie(id))?.value) : null;
  // Without the cookie the page explains how to start again.
  if (!isEmailLinkId(id) || !link) return seeOther(request, EMAIL_LINK_PATH);

  const { supabase, applyTo } = createRequestSupabaseClient(request);
  const { data, error } = await supabase.auth.verifyOtp({
    type: link.type,
    token_hash: link.tokenHash,
  });
  const failure = error ? linkFailure(error) : null;
  if (error) logSupabaseError("email_link_failed", error);
  // The token is still good, so the same button can be pressed again.
  if (failure === "unavailable") return seeOther(request, openLinkPath(id, "unavailable"));

  const mustChoose = !error && link.type === "email" && data.user && isPasswordInDoubt(data.user, request);
  if (mustChoose) await replacePassword(supabase);

  const response = seeOther(
    request,
    failure
      ? failedLinkPath(link.type, failure)
      : link.type === "recovery" || mustChoose
        ? RESET_PASSWORD_PATH
        : safeReturnToPath(request.cookies.get(RETURN_COOKIE)?.value)
  );
  response.cookies.set(emailLinkCookie(id), "", { ...hardenCookieOptions({ path: "/auth" }), maxAge: 0 });
  if (mustChoose && data.user) {
    askForPassword(response, data.user);
  } else if (!failure && link.type === "email") {
    response.cookies.set(RETURN_COOKIE, "", { ...hardenCookieOptions({ path: "/auth" }), maxAge: 0 });
    response.cookies.set(CONFIRMED_COOKIE, data.user?.id ?? "", {
      ...hardenCookieOptions({ path: CONFIRMED_COOKIE_PATH }),
      maxAge: CONFIRMED_MAX_AGE_SECONDS,
    });
  }
  if (!failure && link.type === "recovery" && data.user) {
    response.cookies.set(RECOVERY_COOKIE, data.user.id, {
      ...hardenCookieOptions(),
      maxAge: RECOVERY_MAX_AGE_SECONDS,
    });
  }
  return applyTo(response);
}
