import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../../lib/routeAuth";
import {
  HOLDING_BODY_MAX_BYTES,
  describeWriteError,
  parseNewHolding,
} from "../../../lib/portfolioInput";
import { getOrCreatePortfolio, insertHolding } from "../../../lib/server/portfolioRepo";
import { logCaughtError } from "../../../lib/logger";

const SAVE_FAILED = "Could not save the holding. Please try again.";

/**
 * 201 { status: "inserted", holding } for a new row, 200 { status: "duplicate",
 * holding } when the idempotency key already exists (a retry of a request that
 * landed). The key is required and is never minted here (F033).
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, HOLDING_BODY_MAX_BYTES);
  if (tooLarge) return tooLarge;

  try {
    const supabase = await createRouteSupabaseClient();
    const auth = await requireRouteUser(supabase, req);
    if (auth.response) return auth.response;

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return jsonNoStore({ error: "Invalid body" }, 400);
    }
    const parsed = parseNewHolding(raw);
    if (!parsed.ok) return jsonNoStore({ error: parsed.error }, 400);

    const portfolio = await getOrCreatePortfolio(supabase, auth.user.id);
    if (!portfolio) return jsonNoStore({ error: SAVE_FAILED }, 500);

    const result = await insertHolding(supabase, portfolio.id, parsed.value);
    if (result.status === "error") {
      const { httpStatus, message } = describeWriteError(result.code);
      return jsonNoStore({ error: message }, httpStatus);
    }
    return jsonNoStore(
      { status: result.status, holding: result.holding },
      result.status === "inserted" ? 201 : 200
    );
  } catch (error) {
    logCaughtError("portfolio_holding_post_failed", error);
    return jsonNoStore({ error: SAVE_FAILED }, 500);
  }
}
