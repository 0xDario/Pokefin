/**
 * Reference-data reads for the portfolio UI: product search, the catalog the
 * Collectr import matcher uses, and the in-browser fallback for the portfolio
 * value history (the primary path is GET /api/portfolio/history). Everything
 * here reads tables and RPCs the anonymous role may read (products, sets,
 * product_types, product_price_history, get_market_product_summaries), which
 * is why it can use the browser client (loaded lazily through ./supabaseLoader).
 *
 * It must never touch portfolios, portfolio_holdings or portfolio_lots: the
 * browser client has no session (the session cookie is HttpOnly) and RLS plus
 * migration 0013 reject it there. User-table access lives in
 * lib/server/portfolioRepo.ts behind the /api/portfolio route handlers and is
 * reached from the browser through lib/portfolioApi.ts. eslint.config.mjs
 * enforces this.
 */
import { getSupabase, getSupabaseOrNull } from "./supabaseLoader";
import {
  fetchMarketProductsClient,
  fetchNewestPricedAtClient,
} from "./clientMarketData";
import { PRICE_STALENESS_TOLERANCE_DAYS, utcMidnightMs } from "./marketPulse";
import { resolvePrice } from "./priceGuard";
import {
  applyGuardedPricesToSearchResults,
  missingProductIds,
  type NewestPricedAt,
  type ProductWithPrice,
} from "./priceFreshness";
import { fetchPortfolioHistory, PortfolioApiError } from "./portfolioApi";
import { logCaughtError, logSupabaseError } from "./logger";
import type {
  HoldingWithProduct,
  PortfolioSummary,
  HoldingPerformance,
  PortfolioHistoryPoint,
  ProductSearchResult,
} from "../components/Portfolio/types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The guarded prices, or null when the freshness source itself is unavailable.
 *
 * Null and an empty map mean different things and callers must not conflate
 * them: null is "no verdict was reached", which fails closed onto "--", while
 * a map that simply lacks a product is a verdict about that product — see
 * pickGuardedPrice.
 */
async function getFreshProductsById(): Promise<Map<
  number,
  ProductWithPrice
> | null> {
  try {
    const products = await fetchMarketProductsClient();
    return new Map(products.map((product) => [product.id, product]));
  } catch (error) {
    // Fail closed: an unavailable freshness source means the price is unknown,
    // not that products.usd_price is safe to present as current.
    logCaughtError("portfolio_fresh_prices_failed", error);
    return null;
  }
}

/**
 * Newest recorded_at inside the staleness tolerance, for products the market
 * summaries do not describe.
 *
 * The summaries cover active products only, so a holding of a deactivated one
 * is absent from that map. Absence is not evidence of staleness — but it is
 * not evidence of freshness either, and `products.usd_price` is
 * last-write-wins, so trusting it would let a deactivated product contribute
 * an indefinitely old value to portfolio totals. Rather than guess in either
 * direction, look the freshness up. Usually a no-op: nothing is queried when
 * every product is in the map, which is the normal case.
 */
async function fetchRecordedAtForMissing(
  productsById: Map<number, ProductWithPrice> | null,
  productIds: number[]
): Promise<Map<number, NewestPricedAt>> {
  const missing = missingProductIds(productsById, productIds);
  if (missing.length === 0) return new Map();
  // Scoped to the unmatched ids and shared with the catalog fallback, so the
  // paging and the fail-closed behaviour are defined once.
  return fetchNewestPricedAtClient(missing);
}

async function applyFreshPricesToSearchResults(
  products: ProductSearchResult[],
  productsById: Map<number, ProductWithPrice> | null
): Promise<ProductSearchResult[]> {
  const missingRecordedAt = await fetchRecordedAtForMissing(
    productsById,
    products.map((product) => product.id)
  );
  return applyGuardedPricesToSearchResults(products, productsById, missingRecordedAt);
}

// ============================================
// Analytics & Calculations
// ============================================

type PortfolioPriceHistoryRow = {
  product_id: number;
  usd_price: number;
  recorded_at: string;
};

const PRICE_HISTORY_PAGE_SIZE = 1000;
// A 1Y chart asks for days+14 rows per held product, so 50 pages covered only
// ~132 daily-priced products — reachable, since nothing caps how many holdings
// a portfolio may have. 300 pages covers ~790, past any plausible portfolio,
// and hitting it now FAILS rather than returning the oldest rows as if they
// were all of them.
const PRICE_HISTORY_MAX_PAGES = 300;

/**
 * Every price-history row for these products since `startIso`, paged.
 *
 * PostgREST caps a response at 1000 rows, and this query asks for one row per
 * product per day: 23 held products over a 1Y chart is ~8,200 rows, so a
 * single request returns the oldest 1,000 and silently drops the rest. Ordered
 * ascending, what gets dropped is the recent end — the carried-forward price
 * then fails the freshness check from the truncation point onward and most of
 * the chart reads as unpriced. Ordering breaks ties on id so a row cannot be
 * repeated or skipped across a page boundary.
 */
async function fetchPortfolioPriceHistory(
  productIds: number[],
  startIso: string,
  signal?: AbortSignal
): Promise<{
  rows: PortfolioPriceHistoryRow[] | null;
  error: Parameters<typeof logSupabaseError>[1];
  aborted?: boolean;
}> {
  const supabase = await getSupabaseOrNull("portfolio_price_history_failed");
  if (!supabase) {
    return { rows: null, error: new Error("Supabase client failed to load.") };
  }
  const rows: PortfolioPriceHistoryRow[] = [];

  for (let page = 0; page < PRICE_HISTORY_MAX_PAGES; page++) {
    if (signal?.aborted) return { rows: null, error: null, aborted: true };
    const from = page * PRICE_HISTORY_PAGE_SIZE;
    let query = supabase
      .from("product_price_history")
      .select("product_id, usd_price, recorded_at")
      .in("product_id", productIds)
      .gte("recorded_at", startIso)
      .order("recorded_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PRICE_HISTORY_PAGE_SIZE - 1);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;

    if (signal?.aborted) return { rows: null, error: null, aborted: true };
    if (error) return { rows: null, error };
    if (!data || data.length === 0) return { rows, error: null };

    rows.push(...(data as PortfolioPriceHistoryRow[]));
    if (data.length < PRICE_HISTORY_PAGE_SIZE) return { rows, error: null };
  }

  // Fail closed. Ordered ascending, a truncated read is missing exactly the
  // NEWEST rows, so every carried-forward price expires and the recent chart
  // reads as unpriced — a wrong chart presented as a complete one. An empty
  // chart is the honest answer to "we could not read your history".
  const capError = new Error(
    `Stopped at ${rows.length} rows; the newest history is missing.`
  );
  logCaughtError("portfolio_price_history_page_cap_reached", capError);
  return { rows: null, error: capError };
}

/**
 * Calculate portfolio summary metrics.
 *
 * Unpriced holdings are excluded from the valuation and counted, rather than
 * collapsing the whole portfolio to "unknown": one dead SKU out of twenty-odd
 * holdings should not erase every number on the screen. This is the same
 * degrade-precisely rule the listings guard follows — withhold the part that
 * is unknown, keep reporting the part that is not, and say which is which via
 * unpriced_holdings_count.
 *
 * Gain/loss is deliberately measured against priced_cost_basis, not
 * total_cost_basis: comparing the value of the priced holdings to the cost of
 * all of them would read as a loss the size of the unpriced ones.
 */
export function calculatePortfolioSummary(holdings: HoldingWithProduct[]): PortfolioSummary {
  let totalCostBasis = 0;
  let pricedCostBasis = 0;
  let pricedCurrentValue = 0;
  let pricedHoldings = 0;
  const productIds = new Set<number>();

  for (const holding of holdings) {
    const costBasis = holding.quantity * holding.purchase_price_usd;
    const currentPrice = holding.products?.usd_price ?? null;

    totalCostBasis += costBasis;
    if (currentPrice !== null) {
      pricedHoldings += 1;
      pricedCostBasis += costBasis;
      pricedCurrentValue += holding.quantity * currentPrice;
    }
    productIds.add(holding.product_id);
  }

  // Null when holdings exist but none could be valued — "$0.00" would read as
  // a portfolio that lost everything. An empty portfolio really is worth zero.
  const currentValue =
    holdings.length > 0 && pricedHoldings === 0 ? null : pricedCurrentValue;
  const totalGainLoss =
    currentValue === null ? null : currentValue - pricedCostBasis;
  const totalGainLossPercent =
    totalGainLoss === null
      ? null
      : pricedCostBasis > 0
        ? (totalGainLoss / pricedCostBasis) * 100
        : 0;

  return {
    total_cost_basis: totalCostBasis,
    priced_cost_basis: pricedCostBasis,
    total_current_value: currentValue,
    total_gain_loss: totalGainLoss,
    total_gain_loss_percent: totalGainLossPercent,
    holdings_count: holdings.length,
    unpriced_holdings_count: holdings.length - pricedHoldings,
    unique_products_count: productIds.size,
  };
}

/**
 * Calculate performance for a single holding
 */
export function calculateHoldingPerformance(holding: HoldingWithProduct): HoldingPerformance {
  const costBasis = holding.quantity * holding.purchase_price_usd;
  const currentPrice = holding.products?.usd_price ?? null;
  const currentValue =
    currentPrice === null ? null : holding.quantity * currentPrice;
  const gainLoss = currentValue === null ? null : currentValue - costBasis;
  const gainLossPercent =
    gainLoss === null ? null : costBasis > 0 ? (gainLoss / costBasis) * 100 : 0;

  return {
    holding_id: holding.id,
    cost_basis: costBasis,
    current_value: currentValue,
    gain_loss: gainLoss,
    gain_loss_percent: gainLossPercent,
    purchase_price: holding.purchase_price_usd,
    current_price: currentPrice,
  };
}

/**
 * Fallback only: the portfolio value history computed in the browser from
 * every daily price row of every held product (paged through
 * fetchPortfolioPriceHistory on the anonymous client). getPortfolioHistory
 * uses it only when GET /api/portfolio/history answers 501, i.e. when
 * migration 0029 (get_portfolio_history) is not deployed. Delete it, and
 * fetchPortfolioPriceHistory with PRICE_HISTORY_PAGE_SIZE /
 * PRICE_HISTORY_MAX_PAGES, once 0029 is confirmed applied in production
 * (tracked in audits/HARDENING_FOLLOWUPS.md section 7).
 */
export async function getPortfolioHistoryInBrowser(
  portfolioId: number,
  days: number,
  holdings: HoldingWithProduct[],
  signal?: AbortSignal
): Promise<PortfolioHistoryPoint[]> {
  if (holdings.length === 0) return [];

  // Group holdings by product with purchase-date ordering
  const holdingsByProduct = new Map<
    number,
    { entries: Array<{ date: string; quantity: number }>; index: number; quantity: number }
  >();

  for (const holding of holdings) {
    if (!holdingsByProduct.has(holding.product_id)) {
      holdingsByProduct.set(holding.product_id, { entries: [], index: 0, quantity: 0 });
    }
    holdingsByProduct.get(holding.product_id)!.entries.push({
      date: holding.purchase_date,
      quantity: holding.quantity,
    });
  }

  for (const product of holdingsByProduct.values()) {
    product.entries.sort((a, b) => a.date.localeCompare(b.date));
  }

  const productIds = Array.from(holdingsByProduct.keys());

  // One point per UTC calendar day, ending today in UTC. recorded_at is a UTC
  // timestamp, the chart labels point.date with timeZone "UTC"
  // (PortfolioChartImpl), and the DB compares purchase_date with a UTC
  // current_date. Stepping by local days (setDate) instead made a DST change
  // skip or repeat a date, because a 23 or 25 hour step crosses a UTC midnight
  // twice or not at all.
  const endMs = utcMidnightMs();
  const startMs = endMs - days * DAY_MS;
  // Anchored to UTC midnight, not to now-minus-N-days. isPriceFresh judges by
  // calendar date, so a bound carrying the current time of day would exclude
  // rows recorded earlier on the oldest allowed date; the scraper writes
  // around 04:00 UTC.
  const priceHistoryStartDate = new Date(startMs - PRICE_STALENESS_TOLERANCE_DAYS * DAY_MS);

  const { rows: priceHistory, error, aborted } = await fetchPortfolioPriceHistory(
    productIds,
    priceHistoryStartDate.toISOString(),
    signal
  );

  if (aborted) return [];
  if (error || !priceHistory) {
    logSupabaseError("price_history_fetch_failed", error);
    // Not []: that reads as "no data yet", and this is a failed read.
    throw new Error("Failed to load price history");
  }

  const priceHistoryByProduct = new Map<
    number,
    {
      entries: Array<{ date: string; price: number; recordedAt: string }>;
      index: number;
      price: number | null;
      recordedAt: string | null;
    }
  >();

  for (const holding of holdings) {
    if (!priceHistoryByProduct.has(holding.product_id)) {
      priceHistoryByProduct.set(holding.product_id, {
        entries: [],
        index: 0,
        price: null,
        recordedAt: null,
      });
    }
  }

  for (const entry of priceHistory) {
    const date = entry.recorded_at.split("T")[0];
    const productHistory = priceHistoryByProduct.get(entry.product_id);
    if (productHistory) {
      productHistory.entries.push({
        date,
        price: entry.usd_price,
        recordedAt: entry.recorded_at,
      });
    }
  }

  // Generate date series
  const history: PortfolioHistoryPoint[] = [];

  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const dateStr = new Date(ms).toISOString().slice(0, 10);
    let dailyValue = 0;
    let heldProducts = 0;
    let pricedProducts = 0;

    for (const productId of productIds) {
      const holdingData = holdingsByProduct.get(productId);
      const priceData = priceHistoryByProduct.get(productId);

      if (!holdingData || !priceData) continue;

      while (
        holdingData.index < holdingData.entries.length &&
        holdingData.entries[holdingData.index].date <= dateStr
      ) {
        holdingData.quantity += holdingData.entries[holdingData.index].quantity;
        holdingData.index += 1;
      }

      if (holdingData.quantity === 0) {
        continue;
      }

      heldProducts += 1;

      while (
        priceData.index < priceData.entries.length &&
        priceData.entries[priceData.index].date <= dateStr
      ) {
        priceData.price = priceData.entries[priceData.index].price;
        priceData.recordedAt = priceData.entries[priceData.index].recordedAt;
        priceData.index += 1;
      }

      const referenceDate = new Date(`${dateStr}T12:00:00Z`);
      const asOfThisDay = resolvePrice(
        priceData.price,
        { kind: "timestamp", recordedAt: priceData.recordedAt },
        referenceDate
      );
      if (asOfThisDay.usdPrice === null) {
        continue;
      }

      pricedProducts += 1;
      dailyValue += holdingData.quantity * asOfThisDay.usdPrice;
    }

    // Chart what is known and record the coverage, rather than blanking the
    // whole portfolio because one product has no price on this day. Products
    // are tracked from the day they are added, so a holding bought before its
    // first history row leaves a legitimate gap — holdings 316/318/319 are 56
    // days short — and nulling the day for everyone hides twenty other
    // holdings that were priced perfectly well. Null only when nothing on this
    // day could be valued; zero would read as a portfolio worth nothing.
    history.push({
      date: dateStr,
      value: pricedProducts === 0 ? null : dailyValue,
      priced_products: pricedProducts,
      held_products: heldProducts,
    });
  }

  return history;
}

/**
 * Portfolio value history for the chart: one point per UTC day from
 * today - days through today.
 *
 * Computed in the database by get_portfolio_history (migration 0029, F145)
 * and fetched through GET /api/portfolio/history, which uses the session
 * cookie so RLS on portfolio_holdings applies. One request of ~days+1 rows
 * replaces paging every daily price row of every held product.
 *
 * `holdings` is only used to skip the request for an empty portfolio (the
 * server reads the holdings itself), and to feed the fallback. `portfolioId`
 * is kept for the same reason; the route looks the portfolio up from the
 * session. Rejects on a route or network error; the hook logs it and the chart
 * card says it could not load.
 */
export async function getPortfolioHistory(
  portfolioId: number,
  days: number,
  holdings: HoldingWithProduct[],
  signal?: AbortSignal
): Promise<PortfolioHistoryPoint[]> {
  if (holdings.length === 0) return [];
  try {
    return await fetchPortfolioHistory(days, signal);
  } catch (error) {
    // 501: migration 0029 is not applied yet. Compute in the browser as before.
    if (error instanceof PortfolioApiError && error.status === 501) {
      return getPortfolioHistoryInBrowser(portfolioId, days, holdings, signal);
    }
    throw error;
  }
}

// ============================================
// Product Search
// ============================================

/**
 * Escape Postgres LIKE/ILIKE special characters so user-supplied
 * input cannot be used to enumerate via wildcards (e.g. "%" matching
 * everything when a single character was intended).
 */
function escapeLike(input: string): string {
  return input.replace(/[%_\\]/g, "\\$&");
}

type CatalogRow = ProductSearchResult & {
  sets: { name: string; code: string; release_date: string | null } | null;
};

const CATALOG_PAGE_SIZE = 1000; // PostgREST returns no more rows than this

/** Every product, by id. Rejects when it cannot be read; the caller logs that. */
async function fetchCatalog(): Promise<CatalogRow[]> {
  const supabase = await getSupabase();
  const rows: CatalogRow[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("products")
      .select(`
        id, usd_price, image_url, variant,
        sets ( name, code, release_date ),
        product_types ( name, label )
      `)
      .order("id", { ascending: true })
      .range(rows.length, rows.length + CATALOG_PAGE_SIZE - 1);
    // supabase-js returns a plain object, which the logger cannot describe.
    if (error) throw new Error(`${error.code || "no code"}: ${error.message}`);
    const page = (data || []) as unknown as CatalogRow[];
    rows.push(...page);
    if (page.length < CATALOG_PAGE_SIZE) return rows;
  }
}

const SEARCH_RESULTS_MAX = 50;

/** Lower case and without accents, so "pokemon" finds "Pokémon". */
function foldText(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Search products for adding to portfolio, newest sets first. Every word must
 * occur in the set's name or code, the product type or the variant: most
 * products have no variant, so that column alone finds few of them.
 *
 * Rejects when the search fails: an empty list would tell the visitor that the
 * product is not tracked.
 */
export async function searchProducts(query: string): Promise<ProductSearchResult[]> {
  const words = foldText(query ?? "").split(/\s+/).filter(Boolean);
  if (words.join(" ").length < 2) return [];

  const [catalog, productsById] = await Promise.all([fetchCatalog(), getFreshProductsById()]);
  const matches = catalog
    .filter((product) => {
      const text = foldText(
        [
          product.sets?.name,
          product.sets?.code,
          product.product_types?.label,
          product.product_types?.name,
          product.variant,
        ].join(" ")
      );
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) =>
      (b.sets?.release_date ?? "").localeCompare(a.sets?.release_date ?? "")
    )
    .slice(0, SEARCH_RESULTS_MAX);
  return await applyFreshPricesToSearchResults(matches, productsById);
}

/**
 * Search products by set name
 */
export async function searchProductsBySet(setName: string): Promise<ProductSearchResult[]> {
  const supabase = await getSupabaseOrNull("sets_search_failed");
  if (!supabase) return [];

  // First, find sets matching the name
  const { data: setsData, error: setsError } = await supabase
    .from("sets")
    .select("id")
    .ilike("name", `%${escapeLike(setName)}%`);

  if (setsError || !setsData || setsData.length === 0) {
    if (setsError) logSupabaseError("sets_search_failed", setsError);
    return [];
  }

  const setIds = setsData.map((s) => s.id);

  const [{ data, error }, productsById] = await Promise.all([
    supabase
      .from("products")
      .select(`
        id, usd_price, image_url, variant,
        sets ( name, code ),
        product_types ( name, label )
      `)
      .in("set_id", setIds)
      .limit(50),
    getFreshProductsById(),
  ]);

  if (error) {
    logSupabaseError("products_by_set_search_failed", error);
    return [];
  }

  const products = (data || []) as unknown as ProductSearchResult[];
  return await applyFreshPricesToSearchResults(products, productsById);
}

/**
 * The catalog the Collectr import matches against. Rejects when it cannot be
 * read, for the same reason as searchProducts.
 */
export async function getAllProducts(): Promise<ProductSearchResult[]> {
  const [catalog, productsById] = await Promise.all([fetchCatalog(), getFreshProductsById()]);
  return await applyFreshPricesToSearchResults(catalog, productsById);
}
