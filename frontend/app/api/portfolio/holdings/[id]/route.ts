import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../../../lib/routeAuth";
import {
  HOLDING_BODY_MAX_BYTES,
  describeWriteError,
  parseHoldingUpdate,
} from "../../../../lib/portfolioInput";
import {
  deleteHolding,
  findPortfolioId,
  updateHolding,
} from "../../../../lib/server/portfolioRepo";
import { logCaughtError } from "../../../../lib/logger";

const SAVE_FAILED = "Could not save the holding. Please try again.";
const DELETE_FAILED = "Could not delete the holding. Please try again.";

type HoldingRouteContext = { params: Promise<{ id: string }> };

function parseHoldingId(raw: string): number | null {
  if (!/^\d{1,15}$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

function holdingNotFound() {
  return jsonNoStore({ error: "Holding not found" }, 404);
}

export async function PATCH(req: NextRequest, { params }: HoldingRouteContext) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, HOLDING_BODY_MAX_BYTES);
  if (tooLarge) return tooLarge;

  const holdingId = parseHoldingId((await params).id);
  if (holdingId === null) return jsonNoStore({ error: "Invalid holding id" }, 400);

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
    const parsed = parseHoldingUpdate(raw);
    if (!parsed.ok) return jsonNoStore({ error: parsed.error }, 400);

    const portfolioId = await findPortfolioId(supabase, auth.user.id);
    if (portfolioId === null) return holdingNotFound();

    const result = await updateHolding(supabase, portfolioId, holdingId, parsed.value);
    if (result.status === "not_found") return holdingNotFound();
    if (result.status === "error") {
      const { httpStatus, message } = describeWriteError(result.code);
      return jsonNoStore({ error: message }, httpStatus);
    }
    return jsonNoStore({ holding: result.holding });
  } catch (error) {
    logCaughtError("portfolio_holding_patch_failed", error);
    return jsonNoStore({ error: SAVE_FAILED }, 500);
  }
}

export async function DELETE(req: NextRequest, { params }: HoldingRouteContext) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, 1024);
  if (tooLarge) return tooLarge;

  const holdingId = parseHoldingId((await params).id);
  if (holdingId === null) return jsonNoStore({ error: "Invalid holding id" }, 400);

  try {
    const supabase = await createRouteSupabaseClient();
    const auth = await requireRouteUser(supabase, req);
    if (auth.response) return auth.response;

    const portfolioId = await findPortfolioId(supabase, auth.user.id);
    if (portfolioId === null) return holdingNotFound();

    const result = await deleteHolding(supabase, portfolioId, holdingId);
    if (result.status === "not_found") return holdingNotFound();
    if (result.status === "error") return jsonNoStore({ error: DELETE_FAILED }, 500);
    return jsonNoStore({ ok: true });
  } catch (error) {
    logCaughtError("portfolio_holding_delete_failed", error);
    return jsonNoStore({ error: DELETE_FAILED }, 500);
  }
}
