import { NextRequest } from "next/server";
import { createRouteSupabaseClient } from "../../../lib/routeSupabase";
import { rejectIfBodyTooLarge, rejectIfCsrfFails } from "../../../lib/csrf";
import { jsonNoStore, requireRouteUser } from "../../../lib/routeAuth";
import {
  IMPORT_BODY_MAX_BYTES,
  parseImportEnvelope,
  parseNewHolding,
  type ImportRowResult,
} from "../../../lib/portfolioInput";
import {
  getOrCreatePortfolio,
  insertImportedHoldings,
} from "../../../lib/server/portfolioRepo";
import { logCaughtError } from "../../../lib/logger";
import type { NewHoldingInput } from "../../../components/Portfolio/types";

const IMPORT_FAILED = "Import failed. Please try again.";

/**
 * Body { rows: NewHoldingInput[] } (1..IMPORT_MAX_ROWS_PER_REQUEST). Answers
 * 200 { results: ImportRowResult[] } with one entry per row, in order. An
 * invalid row is reported as that row's error; it does not fail the request.
 */
export async function POST(req: NextRequest) {
  const csrf = rejectIfCsrfFails(req);
  if (csrf) return csrf;
  const tooLarge = rejectIfBodyTooLarge(req, IMPORT_BODY_MAX_BYTES);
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
    const envelope = parseImportEnvelope(raw);
    if (!envelope.ok) return jsonNoStore({ error: envelope.error }, 400);

    const portfolio = await getOrCreatePortfolio(supabase, auth.user.id);
    if (!portfolio) return jsonNoStore({ error: IMPORT_FAILED }, 500);

    const results: ImportRowResult[] = new Array(envelope.value.length);
    const valid: NewHoldingInput[] = [];
    const validIndex: number[] = [];
    envelope.value.forEach((row, index) => {
      const parsed = parseNewHolding(row);
      if (parsed.ok) {
        valid.push(parsed.value);
        validIndex.push(index);
      } else {
        results[index] = { index, status: "error", error: parsed.error };
      }
    });

    if (valid.length > 0) {
      const outcomes = await insertImportedHoldings(supabase, portfolio.id, valid);
      outcomes.forEach((outcome, k) => {
        const index = validIndex[k];
        results[index] =
          outcome.status === "error"
            ? { index, status: "error", error: outcome.error }
            : { index, status: outcome.status };
      });
    }
    return jsonNoStore({ results });
  } catch (error) {
    logCaughtError("portfolio_import_failed", error);
    return jsonNoStore({ error: IMPORT_FAILED }, 500);
  }
}
