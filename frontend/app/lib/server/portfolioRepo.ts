import "server-only";

import type { createRouteSupabaseClient } from "../routeSupabase";
import {
  fetchNewestPricedAtForProducts,
  getCachedMarketProductSummaries,
} from "../serverMarketData";
import {
  applyGuardedPricesToHoldings,
  missingProductIds,
  type NewestPricedAt,
  type ProductWithPrice,
} from "../priceFreshness";
import { logCaughtError, logSupabaseError } from "../logger";
import { PORTFOLIO_FULL_MESSAGE, ROW_LIMIT_CODE } from "../rowLimits";
import type {
  HoldingWithProduct,
  NewHoldingInput,
  Portfolio,
  PortfolioHistoryPoint,
  UpdateHolding,
} from "../../components/Portfolio/types";

type RouteSupabase = Awaited<ReturnType<typeof createRouteSupabaseClient>>;

// Same columns and embeds the old client getHoldings selected (portfolio.ts:271-278).
const HOLDING_SELECT = `
  id, portfolio_id, product_id, quantity, purchase_price_usd, purchase_date, notes, created_at, updated_at,
  products (
    id, usd_price, image_url, variant, url,
    sets ( id, name, code, release_date, expansion_type, generations ( id, name ) ),
    product_types ( id, name, label )
  )`;

const KEY_LOOKUP_BATCH = 100; // 100 uuids keep the ?in=() URL around 4 KB
const INSERT_BATCH = 50;

/**
 * Guarded market prices, or null when the summaries are unavailable (fail
 * closed: null withholds every price, see pickGuardedPrice). Never rejects, so
 * callers may start it early and drop it on an error path.
 */
async function loadGuardedProducts(): Promise<Map<number, ProductWithPrice> | null> {
  try {
    const products = await getCachedMarketProductSummaries();
    return new Map(products.map((p) => [p.id, p]));
  } catch (error) {
    logCaughtError("portfolio_fresh_prices_failed", error);
    return null;
  }
}

async function guardHoldings(
  holdings: HoldingWithProduct[],
  productsById: Map<number, ProductWithPrice> | null
): Promise<HoldingWithProduct[]> {
  if (holdings.length === 0) return holdings;
  const missing = missingProductIds(productsById, holdings.map((h) => h.product_id));
  const missingRecordedAt: Map<number, NewestPricedAt> =
    missing.length > 0 ? await fetchNewestPricedAtForProducts(missing) : new Map();
  return applyGuardedPricesToHoldings(holdings, productsById, missingRecordedAt);
}

async function guardOne(row: unknown): Promise<HoldingWithProduct> {
  const [holding] = await guardHoldings(
    [row as HoldingWithProduct],
    await loadGuardedProducts()
  );
  return holding;
}

/**
 * The caller's portfolio, created on first use. portfolios_user_id_uidx
 * (migration 0003) allows one per user, so two first loads racing each other
 * make one INSERT fail with 23505: read the winner instead of failing.
 */
export async function getOrCreatePortfolio(
  supabase: RouteSupabase,
  userId: string
): Promise<Portfolio | null> {
  const select = () =>
    supabase
      .from("portfolios")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

  const { data: existing, error: fetchError } = await select();
  if (fetchError) {
    logSupabaseError("portfolio_fetch_failed", fetchError);
    return null;
  }
  if (existing) return existing as Portfolio;

  const { data: created, error: createError } = await supabase
    .from("portfolios")
    .insert({ user_id: userId, name: "My Portfolio" })
    .select()
    .single();
  if (!createError) return created as Portfolio;

  if (createError.code === "23505") {
    const { data: winner, error: rereadError } = await select();
    if (winner) return winner as Portfolio;
    if (rereadError) logSupabaseError("portfolio_reread_failed", rereadError);
    return null;
  }
  logSupabaseError("portfolio_create_failed", createError);
  return null;
}

/** The caller's portfolio id, or null when none exists. Throws on a query error. */
export async function findPortfolioId(
  supabase: RouteSupabase,
  userId: string
): Promise<number | null> {
  const { data, error } = await supabase
    .from("portfolios")
    .select("id")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();
  if (error) {
    logSupabaseError("portfolio_lookup_failed", error);
    throw new Error("portfolio_lookup_failed");
  }
  return data ? (data as { id: number }).id : null;
}

/**
 * Everything the dashboard needs in one server round trip (F144): the
 * portfolio (created if missing) and its holdings with the freshness verdict
 * applied. The market summaries load starts first so it overlaps the two
 * PostgREST queries. Null on any failure: an empty holdings list on a failed
 * read would look like a portfolio that lost everything.
 */
export async function loadPortfolioPayload(
  supabase: RouteSupabase,
  userId: string
): Promise<{ portfolio: Portfolio; holdings: HoldingWithProduct[] } | null> {
  const productsPromise = loadGuardedProducts();
  const portfolio = await getOrCreatePortfolio(supabase, userId);
  if (!portfolio) return null;

  const { data, error } = await supabase
    .from("portfolio_holdings")
    .select(HOLDING_SELECT)
    .eq("portfolio_id", portfolio.id)
    .order("created_at", { ascending: false });
  if (error) {
    logSupabaseError("holdings_fetch_failed", error);
    return null;
  }
  const holdings = await guardHoldings(
    (data ?? []) as unknown as HoldingWithProduct[],
    await productsPromise
  );
  return { portfolio, holdings };
}

export type InsertHoldingResult =
  | { status: "inserted" | "duplicate"; holding: HoldingWithProduct }
  | { status: "error"; code: string | null };

/**
 * Insert one holding. A 23505 on portfolio_holdings_idem_uidx means an earlier
 * attempt with the same key already landed: that is success ("duplicate"),
 * and the existing row is returned so the UI can show it.
 */
export async function insertHolding(
  supabase: RouteSupabase,
  portfolioId: number,
  input: NewHoldingInput
): Promise<InsertHoldingResult> {
  const { data, error } = await supabase
    .from("portfolio_holdings")
    .insert({ portfolio_id: portfolioId, ...input })
    .select(HOLDING_SELECT)
    .single();
  if (!error) return { status: "inserted", holding: await guardOne(data) };

  if (error.code === "23505") {
    const { data: existing, error: readError } = await supabase
      .from("portfolio_holdings")
      .select(HOLDING_SELECT)
      .eq("portfolio_id", portfolioId)
      .eq("client_idempotency_key", input.client_idempotency_key)
      .maybeSingle();
    if (existing) return { status: "duplicate", holding: await guardOne(existing) };
    logSupabaseError("holding_duplicate_reread_failed", readError);
    return { status: "error", code: "23505" };
  }
  logSupabaseError("holding_insert_failed", error);
  return { status: "error", code: error.code ?? null };
}

export type UpdateHoldingResult =
  | { status: "updated"; holding: HoldingWithProduct }
  | { status: "not_found" }
  | { status: "error"; code: string | null };

/**
 * One statement, scoped to the caller's portfolio: the portfolio_id filter is
 * the defense in depth that userOwnsHolding used to add with an extra round
 * trip, and RLS still applies underneath.
 */
export async function updateHolding(
  supabase: RouteSupabase,
  portfolioId: number,
  holdingId: number,
  updates: UpdateHolding
): Promise<UpdateHoldingResult> {
  const { data, error } = await supabase
    .from("portfolio_holdings")
    .update(updates)
    .eq("id", holdingId)
    .eq("portfolio_id", portfolioId)
    .select(HOLDING_SELECT)
    .maybeSingle();
  if (error) {
    logSupabaseError("holding_update_failed", error);
    return { status: "error", code: error.code ?? null };
  }
  if (!data) return { status: "not_found" };
  return { status: "updated", holding: await guardOne(data) };
}

export type DeleteHoldingResult =
  | { status: "deleted" | "not_found" }
  | { status: "error"; code: string | null };

export async function deleteHolding(
  supabase: RouteSupabase,
  portfolioId: number,
  holdingId: number
): Promise<DeleteHoldingResult> {
  const { data, error } = await supabase
    .from("portfolio_holdings")
    .delete()
    .eq("id", holdingId)
    .eq("portfolio_id", portfolioId)
    .select("id");
  if (error) {
    logSupabaseError("holding_delete_failed", error);
    return { status: "error", code: error.code ?? null };
  }
  return { status: data && data.length > 0 ? "deleted" : "not_found" };
}

export type ImportOutcome =
  | { status: "imported" | "duplicate" }
  | { status: "error"; error: string };

function toInsertRow(portfolioId: number, row: NewHoldingInput) {
  return { portfolio_id: portfolioId, ...row };
}

function importErrorMessage(code: string | null | undefined): string {
  if (code === "23503") return "Product no longer exists";
  if (code === ROW_LIMIT_CODE) return PORTFOLIO_FULL_MESSAGE;
  if (code === "23514" || code === "22007" || code === "22008" || code === "22P02") {
    return "A value is out of range";
  }
  return "Failed to add holding to portfolio";
}

/**
 * Bulk insert for the Collectr import, one outcome per input row (same order).
 *
 * 1. Keys that already exist are earlier attempts that landed: "duplicate".
 *    Looked up first because PostgREST cannot express ON CONFLICT against the
 *    PARTIAL unique index portfolio_holdings_idem_uidx (the WHERE predicate
 *    cannot be passed), so upsert/ignoreDuplicates would fail with 42P10.
 * 2. The rest go in batches of INSERT_BATCH. A batch that fails (a concurrent
 *    retry, a deleted product, a CHECK violation) is retried row by row so one
 *    bad row cannot sink its neighbours. Once the portfolio is full, no later
 *    row can fit, so the rest is not tried.
 * Throws only when the key lookup itself fails; the route turns that into 500
 * and the client retries with the same keys.
 */
export async function insertImportedHoldings(
  supabase: RouteSupabase,
  portfolioId: number,
  rows: NewHoldingInput[]
): Promise<ImportOutcome[]> {
  const outcomes: ImportOutcome[] = new Array(rows.length);

  const existing = new Set<string>();
  for (let i = 0; i < rows.length; i += KEY_LOOKUP_BATCH) {
    const keys = rows.slice(i, i + KEY_LOOKUP_BATCH).map((r) => r.client_idempotency_key);
    const { data, error } = await supabase
      .from("portfolio_holdings")
      .select("client_idempotency_key")
      .eq("portfolio_id", portfolioId)
      .in("client_idempotency_key", keys);
    if (error) {
      logSupabaseError("import_key_lookup_failed", error);
      throw new Error("import_key_lookup_failed");
    }
    for (const row of (data ?? []) as Array<{ client_idempotency_key: string | null }>) {
      if (row.client_idempotency_key) existing.add(row.client_idempotency_key);
    }
  }

  const pending: number[] = [];
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const key = row.client_idempotency_key;
    if (existing.has(key) || seen.has(key)) {
      outcomes[i] = { status: "duplicate" };
    } else {
      seen.add(key);
      pending.push(i);
    }
  });

  let isFull = false;
  for (let b = 0; b < pending.length; b += INSERT_BATCH) {
    const batch = pending.slice(b, b + INSERT_BATCH);
    if (isFull) {
      for (const i of batch) outcomes[i] = { status: "error", error: PORTFOLIO_FULL_MESSAGE };
      continue;
    }
    const { error } = await supabase
      .from("portfolio_holdings")
      .insert(batch.map((i) => toInsertRow(portfolioId, rows[i])));
    if (!error) {
      for (const i of batch) outcomes[i] = { status: "imported" };
      continue;
    }
    logSupabaseError("import_batch_insert_failed", error);
    for (const i of batch) {
      if (isFull) {
        outcomes[i] = { status: "error", error: PORTFOLIO_FULL_MESSAGE };
        continue;
      }
      const { error: rowError } = await supabase
        .from("portfolio_holdings")
        .insert(toInsertRow(portfolioId, rows[i]));
      isFull = rowError?.code === ROW_LIMIT_CODE;
      outcomes[i] = !rowError
        ? { status: "imported" }
        : rowError.code === "23505"
          ? { status: "duplicate" }
          : { status: "error", error: importErrorMessage(rowError.code) };
    }
  }
  return outcomes;
}

/** One row of public.get_portfolio_history (migration 0029). */
type PortfolioHistoryRow = {
  point_date: string;
  value: number | null;
  priced_products: number;
  held_products: number;
};

export type PortfolioHistoryResult =
  | { status: "ok"; points: PortfolioHistoryPoint[] }
  | { status: "rpc_missing" }
  | { status: "error" };

/**
 * PostgREST answers PGRST202 when the function is not in its schema cache
 * (migration 0029 not applied yet); Postgres itself says 42883. Either way
 * the browser falls back to computing the chart itself.
 */
const RPC_MISSING_CODES = new Set(["PGRST202", "42883"]);

/**
 * The caller's portfolio value history, one point per UTC day from
 * today - days through today (days + 1 points), computed in the database by
 * get_portfolio_history (F145). SECURITY INVOKER: the cookie-backed client
 * carries the user's JWT, so RLS on portfolio_holdings still applies, and the
 * portfolio id is looked up here rather than taken from the request.
 * Throws only when the portfolio lookup itself fails.
 */
export async function loadPortfolioHistory(
  supabase: RouteSupabase,
  userId: string,
  days: number
): Promise<PortfolioHistoryResult> {
  const portfolioId = await findPortfolioId(supabase, userId);
  if (portfolioId === null) return { status: "ok", points: [] };

  const { data, error } = await supabase.rpc("get_portfolio_history", {
    p_portfolio_id: portfolioId,
    p_days: days,
  });
  if (error) {
    if (error.code && RPC_MISSING_CODES.has(error.code)) {
      logSupabaseError("portfolio_history_rpc_missing", error);
      return { status: "rpc_missing" };
    }
    logSupabaseError("portfolio_history_rpc_failed", error);
    return { status: "error" };
  }

  const rows = (Array.isArray(data) ? data : []) as PortfolioHistoryRow[];
  return {
    status: "ok",
    points: rows.map((row) => ({
      date: row.point_date,
      value: row.value === null ? null : Number(row.value),
      priced_products: row.priced_products,
      held_products: row.held_products,
    })),
  };
}
