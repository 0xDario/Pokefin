import "server-only";

import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import type { createRouteSupabaseClient } from "./routeSupabase";
import { isAuthoritativeSignedOut } from "./authSession";

type RouteSupabaseClient = Awaited<ReturnType<typeof createRouteSupabaseClient>>;

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

const UNAVAILABLE = "Service temporarily unavailable. Please try again.";

/**
 * Resolve the caller from the HttpOnly session cookie.
 * Returns the user, or a response to send as-is: 401 when the session is
 * authoritatively missing or rejected, 503 when GoTrue could not answer
 * (network, 5xx, 429). A 503 must never be read as "signed out" (review F063).
 */
export async function requireRouteUser(
  supabase: RouteSupabaseClient
): Promise<{ user: User; response: null } | { user: null; response: NextResponse }> {
  try {
    const { data, error } = await supabase.auth.getUser();
    if (data.user) return { user: data.user, response: null };
    if (isAuthoritativeSignedOut(error)) {
      return { user: null, response: jsonNoStore({ error: "Unauthorized" }, 401) };
    }
    return { user: null, response: jsonNoStore({ error: UNAVAILABLE }, 503) };
  } catch {
    return { user: null, response: jsonNoStore({ error: UNAVAILABLE }, 503) };
  }
}
