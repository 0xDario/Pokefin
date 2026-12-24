import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../lib/routeSupabase";
import { rejectIfNotAppRequest } from "../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../lib/routeAuth";
import { loadPortfolioPayload } from "../../lib/server/portfolioRepo";
import { logCaughtError } from "../../lib/logger";

const LOAD_FAILED = "Failed to load portfolio";

/**
 * The caller's portfolio (created on first use) and its holdings with the
 * price-freshness verdict applied, in one response. Replaces three dependent
 * browser round trips that ran as anon and were rejected by RLS (F001, F144).
 * History is not included: it depends on the timeframe and is loaded by the
 * hook separately, from GET /api/portfolio/history.
 */
export async function GET(req: NextRequest) {
  const forbidden = rejectIfNotAppRequest(req);
  if (forbidden) return forbidden;

  try {
    const supabase = await createRouteSupabaseClient();
    const auth = await requireRouteUser(supabase, req);
    if (auth.response) return auth.response;

    const payload = await loadPortfolioPayload(supabase, auth.user.id);
    if (!payload) return jsonNoStore({ error: LOAD_FAILED }, 500);
    return jsonNoStore(payload);
  } catch (error) {
    logCaughtError("portfolio_get_failed", error);
    return jsonNoStore({ error: LOAD_FAILED }, 500);
  }
}
