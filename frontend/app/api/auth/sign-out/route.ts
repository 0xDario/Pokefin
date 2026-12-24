import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { expireSessionCookies } from "../../../lib/authCookies";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logCaughtError, logSupabaseError } from "../../../lib/logger";

/**
 * Ends the session in this browser in every case, and on the auth service when
 * that answers. auth-js keeps the cookies when its request fails, so a sign-out
 * during an outage used to leave the account open for the next person at the
 * computer. The default scope is kept on purpose: it also ends the visitor's
 * sessions on other devices.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 256);
  if (tooLarge) return tooLarge;

  const cookieStore = await cookies();
  const before = cookieStore.getAll();
  try {
    const supabase = await createRouteSupabaseClient();
    const { error } = await supabase.auth.signOut();
    if (error) logSupabaseError("sign_out_not_revoked", error);
  } catch (err) {
    logCaughtError("sign_out_not_revoked", err);
  }
  expireSessionCookies(cookieStore, before);
  return NextResponse.json({ ok: true });
}
