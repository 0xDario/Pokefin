import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ACCOUNT_HEADER } from "../../../lib/accountHeader";
import { DELETED_COOKIE, DELETED_MAX_AGE_SECONDS, expireSessionCookies } from "../../../lib/authCookies";
import { hardenCookieOptions } from "../../../lib/cookieOptions";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { requireRouteUser } from "../../../lib/routeAuth";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";

export async function DELETE(request: NextRequest) {
  // CSRF gate shared by every state-changing route (lib/csrf.ts): the
  // x-pokefin-request header plus an allowlisted Origin.
  const csrf = rejectIfCsrfFails(request);
  if (csrf) return csrf;
  // DELETE reads no body; anything above 1 KiB suggests abuse.
  const tooLarge = rejectIfBodyTooLarge(request, 1024);
  if (tooLarge) return tooLarge;

  const cookieStore = await cookies();
  const before = cookieStore.getAll();
  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, request);
  // The first answer got lost on the way and the visitor tried again.
  const receipt = before.find(({ name }) => name === DELETED_COOKIE)?.value;
  const hasReceipt = Boolean(receipt) && receipt === request.headers.get(ACCOUNT_HEADER);
  if (auth.accountGone || (hasReceipt && auth.response?.status === 401)) {
    expireSessionCookies(cookieStore, before);
    return NextResponse.json({ success: true });
  }
  if (auth.response) return auth.response;

  // The delete_my_account() SECURITY DEFINER RPC deletes auth.users
  // and cascades through profiles/portfolios/portfolio_holdings/
  // portfolio_lots/box_recipes. No service-role key required.
  const { error: rpcError } = await supabase.rpc("delete_my_account");
  if (rpcError) {
    logSupabaseError("delete_my_account_failed", rpcError);
    return NextResponse.json({ error: "Failed to delete account" }, { status: 500 });
  }

  // Every session of the account went with it, so there is nothing to revoke.
  expireSessionCookies(cookieStore, before);
  cookieStore.set(DELETED_COOKIE, auth.user.id, {
    ...hardenCookieOptions({ path: "/api/account" }),
    maxAge: DELETED_MAX_AGE_SECONDS,
  });
  return NextResponse.json({ success: true });
}
