import { NextRequest, NextResponse } from "next/server";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { logSupabaseError } from "../../../lib/logger";
import { requireRouteUser } from "../../../lib/routeAuth";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";

/**
 * GDPR Art. 15 / 20: data portability.
 * Returns everything we hold about the caller as JSON; what that is, is decided
 * by export_my_data() (migration 0053). CSRF-gated identically to
 * DELETE /api/account/delete.
 */
export async function POST(request: NextRequest) {
  const csrf = rejectIfCsrfFails(request);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(request, 1024);
  if (tooLarge) return tooLarge;

  // The request says which account the page shows: a stale tab must not hand
  // out the data of an account that signed in elsewhere in the browser.
  const supabase = await createRouteSupabaseClient();
  const auth = await requireRouteUser(supabase, request);
  if (auth.response) return auth.response;

  const { data, error: rpcError } = await supabase.rpc("export_my_data");
  if (rpcError) {
    logSupabaseError("export_my_data_failed", rpcError);
    return NextResponse.json({ error: "Failed to export data" }, { status: 500 });
  }

  return new NextResponse(JSON.stringify(data ?? {}, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="pokefin-data-${auth.user.id}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
