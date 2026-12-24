import "server-only";

import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { ACCOUNT_CHANGED_CODE, ACCOUNT_HEADER } from "./accountHeader";
import type { createRouteSupabaseClient } from "./routeSupabase";
import { isAccountGone, isAuthoritativeSignedOut } from "./authSession";
import { AUTH_MESSAGES } from "./authErrors";

type RouteSupabaseClient = Awaited<ReturnType<typeof createRouteSupabaseClient>>;

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

const UNAVAILABLE = "Service temporarily unavailable. Please try again.";

type RouteUser =
  | { user: User; response: null; accountGone: false }
  | { user: null; response: NextResponse; accountGone: boolean };

const refuse = (response: NextResponse, accountGone = false): RouteUser => ({
  user: null,
  response,
  accountGone,
});

/**
 * Resolve the caller from the HttpOnly session cookie.
 * Returns the user, or a response to send as-is: 401 when the session is
 * authoritatively missing or rejected (`accountGone` when that is because the
 * account was deleted), 503 when GoTrue could not answer (network, 5xx, 429).
 * A 503 must never be read as "signed out" (review F063).
 *
 * Pass the request to a route that changes or hands out an account's data: a
 * tab can still show one account after another one signed in elsewhere in the
 * browser. When the page says which account it shows (ACCOUNT_HEADER) and that
 * is not the session's, the answer is a 409 and nothing happens.
 */
export async function requireRouteUser(
  supabase: RouteSupabaseClient,
  request?: { headers: Headers }
): Promise<RouteUser> {
  try {
    const { data, error } = await supabase.auth.getUser();
    if (data.user) {
      const shown = request?.headers.get(ACCOUNT_HEADER);
      if (shown && shown !== data.user.id) {
        return refuse(
          jsonNoStore({ error: AUTH_MESSAGES.accountChanged, code: ACCOUNT_CHANGED_CODE }, 409)
        );
      }
      return { user: data.user, response: null, accountGone: false };
    }
    if (isAuthoritativeSignedOut(error)) {
      return refuse(jsonNoStore({ error: "Unauthorized" }, 401), isAccountGone(error));
    }
    return refuse(jsonNoStore({ error: UNAVAILABLE }, 503));
  } catch {
    return refuse(jsonNoStore({ error: UNAVAILABLE }, 503));
  }
}
