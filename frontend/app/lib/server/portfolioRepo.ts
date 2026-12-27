import "server-only";

import type { createRouteSupabaseClient } from "../routeSupabase";
import {
  fetchNewestPricedAtForProducts,
  getCurrentMarketProductSummaries,
} from "../serverMarketData";
import {
  applyGuardedPricesToHoldings,
  missingProductIds,
  type NewestPricedAt,
  type ProductWithPrice,
} from "../priceFreshness";
import { logCaughtError, logSupabaseError } from "../logger";
import {
  CAD_NOT_READY_MESSAGE,
  MISSING_COLUMN_CODE,
  NO_RATE_CODE,
  NO_RATE_MESSAGE,
} from "../portfolioInput";
import { PORTFOLIO_FULL_MESSAGE, ROW_LIMIT_CODE } from "../rowLimits";
import { utcDateKey } from "../validation";
import { loadDailyRates } from "./dailyRates";
import type {
  HoldingWithProduct,
  NewHoldingInput,
  Portfolio,
  PortfolioHistoryPoint,
  PortfolioPayload,
  UpdateHolding,
} from "../../components/Portfolio/types";

type RouteSupabase = Awaited<ReturnType<typeof createRouteSupabaseClient>>;

// `*` and not a list: purchase_currency and purchase_price_native do not exist
// before migration 0051, and naming a missing column fails the whole read.
const HOLDING_SELECT = `
  *,
  products (
    id, usd_price, image_url, variant, url, active,
    sets ( id, name, code, release_date, expansion_type, generations ( id, name ) ),
    product_types ( id, name, label )
  )`;

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 1000; // PostgREST returns no more rows than this
const KEY_LOOKUP_BATCH = 100; // 100 uuids keep the ?in=() URL around 4 KB
const INSERT_BATCH = 50;
/** What was saved is confirmed soon, if need be with an older price. */
export const PRICE_WAIT_AFTER_WRITE_MS = 1_000;

/**
 * Guarded market prices, or null when the summaries are unavailable (fail
 * closed: null withholds every price, see pickGuardedPrice). Never rejects, so
 * callers may start it early and drop it on an error path.
 */
async function loadGuardedProducts(waitMs?: number): Promise<Map<number, ProductWithPrice> | null> {
  try {
    const products = await getCurrentMarketProductSummaries(waitMs);
    return new Map(products.map((p) => [p.id, p]));
  } catch (error) {
    logCaughtError("portfolio_fresh_prices_failed", error);
    return null;
  }
}

/** Null when it could not be read, or not in time. */
async function loadNewestPricedAt(
  productIds: number[],
  waitMs?: number
): Promise<Map<number, NewestPricedAt> | null> {
  const read = fetchNewestPricedAtForProducts(productIds).catch(() => null);
  if (waitMs === undefined) return read;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  return Promise.race([read, limit]).finally(() => clearTimeout(timer));
}

async function guardHoldings(
  holdings: HoldingWithProduct[],
  productsById: Map<number, ProductWithPrice> | null,
  waitMs?: number
): Promise<HoldingWithProduct[]> {
  if (holdings.length === 0) return holdings;
  const missing = missingProductIds(productsById, holdings.map((h) => h.product_id));
  const missingRecordedAt = missing.length > 0 ? await loadNewestPricedAt(missing, waitMs) : new Map();
  return applyGuardedPricesToHoldings(holdings, productsById, missingRecordedAt);
}

async function guardOne(row: unknown): Promise<HoldingWithProduct> {
  const [holding] = await guardHoldings(
    [row as HoldingWithProduct],
    await loadGuardedProducts(PRICE_WAIT_AFTER_WRITE_MS),
    PRICE_WAIT_AFTER_WRITE_MS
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
 * portfolio (created if missing), its holdings with the freshness verdict
 * applied, and the exchange rates to show their cost with. The shared reads
 * start first so they overlap the PostgREST queries. Null when the portfolio or
 * its holdings cannot be read: an empty holdings list on a failed read would
 * look like a portfolio that lost everything.
 */
export async function loadPortfolioPayload(
  supabase: RouteSupabase,
  userId: string
): Promise<PortfolioPayload | null> {
  const productsPromise = loadGuardedProducts();
  const ratesPromise = loadDailyRates();
  const portfolio = await getOrCreatePortfolio(supabase, userId);
  if (!portfolio) return null;

  const rows: HoldingWithProduct[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("portfolio_holdings")
      .select(HOLDING_SELECT)
      .eq("portfolio_id", portfolio.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) {
      logSupabaseError("holdings_fetch_failed", error);
      return null;
    }
    rows.push(...((data ?? []) as unknown as HoldingWithProduct[]));
    if ((data ?? []).length < PAGE_SIZE) break;
  }
  return {
    portfolio,
    holdings: await guardHoldings(rows, await productsPromise),
    daily_rates: await ratesPromise,
  };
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
  const update = (values: object) =>
    supabase
      .from("portfolio_holdings")
      .update(values)
      .eq("id", holdingId)
      .eq("portfolio_id", portfolioId)
      .select(HOLDING_SELECT)
      .maybeSingle();
  let { data, error } = await update(updates);
  if (error?.code === MISSING_COLUMN_CODE && updates.purchase_currency === "USD") {
    // Before migration 0051 every price is in USD, and there is no column to say so.
    ({ data, error } = await update({ ...updates, purchase_currency: undefined }));
  }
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

/** Without a type: the client infers one shape from a batch, and rows in USD and in CAD differ. */
function toInsertRow(portfolioId: number, row: NewHoldingInput): Record<string, unknown> {
  return { portfolio_id: portfolioId, ...row };
}

function importErrorMessage(code: string | null | undefined): string {
  if (code === "23503") return "Product no longer exists";
  if (code === ROW_LIMIT_CODE) return PORTFOLIO_FULL_MESSAGE;
  if (code === MISSING_COLUMN_CODE) return CAD_NOT_READY_MESSAGE;
  if (code === NO_RATE_CODE) return NO_RATE_MESSAGE;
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
      // Rows in USD and in CAD name different columns: leave the missing ones to the database.
      .insert(batch.map((i) => toInsertRow(portfolioId, rows[i])), { defaultToNull: false });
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
  | { status: "error" };

/** The function does not exist: what PostgREST and Postgres call it. */
const RPC_MISSING_CODES = new Set(["PGRST202", "42883"]);

const YEAR_DAYS = 365;
const ALL_DAYS_MIN = 7;

/**
 * How many days back the chart's "ALL" range goes: to the first day the
 * portfolio held something with a price (get_portfolio_first_day, migration
 * 0052), and a week at least, so that there is an axis. One year before 0052.
 */
async function daysSinceFirstPrice(supabase: RouteSupabase, portfolioId: number): Promise<number> {
  const { data, error } = await supabase.rpc("get_portfolio_first_day", { p_portfolio_id: portfolioId });
  if (error) {
    logSupabaseError("portfolio_first_day_failed", error);
    if (error.code && RPC_MISSING_CODES.has(error.code)) return YEAR_DAYS;
    throw new Error("portfolio_first_day_failed");
  }
  if (typeof data !== "string") return ALL_DAYS_MIN;
  return Math.max(ALL_DAYS_MIN, Math.round((Date.parse(utcDateKey()) - Date.parse(data)) / DAY_MS));
}

/**
 * The caller's portfolio value history, one point per UTC day from
 * today - days through today (days + 1 points), computed in the database by
 * get_portfolio_history (F145). SECURITY INVOKER: the cookie-backed client
 * carries the user's JWT, so RLS on portfolio_holdings still applies, and the
 * portfolio id is looked up here rather than taken from the request.
 * Throws when the portfolio, or the start of "all", cannot be looked up.
 */
export async function loadPortfolioHistory(
  supabase: RouteSupabase,
  userId: string,
  days: number | "all"
): Promise<PortfolioHistoryResult> {
  const portfolioId = await findPortfolioId(supabase, userId);
  if (portfolioId === null) return { status: "ok", points: [] };

  const p_days = days === "all" ? await daysSinceFirstPrice(supabase, portfolioId) : days;
  const rows: PortfolioHistoryRow[] = [];
  for (;;) {
    const { data, error } = await supabase
      .rpc("get_portfolio_history", { p_portfolio_id: portfolioId, p_days })
      .order("point_date")
      .range(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) {
      logSupabaseError("portfolio_history_rpc_failed", error);
      return { status: "error" };
    }
    const page = (Array.isArray(data) ? data : []) as PortfolioHistoryRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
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
