import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { ACCOUNT_HEADER } from "../../../lib/accountHeader";
import { DELETED_COOKIE, expireSessionCookies } from "../../../lib/authCookies";
import { rejectIfNotAppRequest } from "../../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../../lib/routeAuth";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";

/**
 * Is the account that the page shows gone? For a page whose DELETE got no
 * answer. It deletes nothing: that is never repeated without the visitor.
 *
 * `deleted` is true with proof (the receipt that the DELETE left in this
 * browser, or the auth service saying that the user no longer exists), false
 * when the account is there, and null when nobody can tell. A missing session
 * is no proof: it can also have ended before the deletion ran.
 */
export async function GET(request: NextRequest) {
  const forbidden = rejectIfNotAppRequest(request);
  if (forbidden) return forbidden;

  const shown = request.headers.get(ACCOUNT_HEADER);
  if (shown && request.cookies.get(DELETED_COOKIE)?.value === shown) {
    return jsonNoStore({ deleted: true });
  }
  const cookieStore = await cookies();
  const before = cookieStore.getAll();
  const auth = await requireRouteUser(await createRouteSupabaseClient());
  if (auth.accountGone) {
    // The answer that would have ended this session is the one that got lost.
    expireSessionCookies(cookieStore, before);
    return jsonNoStore({ deleted: true });
  }
  return jsonNoStore({ deleted: auth.user && auth.user.id === shown ? false : null });
}
