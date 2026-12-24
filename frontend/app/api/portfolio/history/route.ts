import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfNotAppRequest } from "../../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../../lib/routeAuth";
import { parseHistoryDays } from "../../../lib/portfolioInput";
import { loadPortfolioHistory } from "../../../lib/server/portfolioRepo";
import { logCaughtError } from "../../../lib/logger";

const LOAD_FAILED = "Failed to load portfolio history";

/**
 * GET /api/portfolio/history?days=N: the caller's portfolio value history,
 * N + 1 daily points ending today (UTC), as { points: PortfolioHistoryPoint[] }.
 * Computed by the get_portfolio_history RPC (migration 0029, finding F145)
 * instead of paging every price row to the browser.
 *
 * 501 means the RPC is not deployed yet; lib/portfolio.ts then computes the
 * chart in the browser as before. Remove that branch once 0029 is confirmed
 * applied in production.
 */
export async function GET(req: NextRequest) {
  const forbidden = rejectIfNotAppRequest(req);
  if (forbidden) return forbidden;

  const days = parseHistoryDays(req.nextUrl.searchParams.get("days"));
  if (!days.ok) return jsonNoStore({ error: days.error }, 400);

  try {
    const supabase = await createRouteSupabaseClient();
    const auth = await requireRouteUser(supabase);
    if (auth.response) return auth.response;

    const result = await loadPortfolioHistory(supabase, auth.user.id, days.value);
    if (result.status === "rpc_missing") {
      return jsonNoStore({ error: "Portfolio history is not available yet" }, 501);
    }
    if (result.status === "error") return jsonNoStore({ error: LOAD_FAILED }, 500);
    return jsonNoStore({ points: result.points });
  } catch (error) {
    logCaughtError("portfolio_history_get_failed", error);
    return jsonNoStore({ error: LOAD_FAILED }, 500);
  }
}
