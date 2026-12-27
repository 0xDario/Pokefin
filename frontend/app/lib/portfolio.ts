/**
 * The portfolio's arithmetic, and its reference-data reads: product search and
 * the catalog the Collectr import matcher uses. The reads use tables and RPCs
 * the anonymous role may read (products, sets, product_types,
 * get_market_product_summaries), which is why they can use the browser client
 * (loaded lazily through ./supabaseLoader).
 *
 * It must never touch portfolios, portfolio_holdings or portfolio_lots: the
 * browser client has no session (the session cookie is HttpOnly) and RLS plus
 * migration 0013 reject it there. User-table access lives in
 * lib/server/portfolioRepo.ts behind the /api/portfolio route handlers and is
 * reached from the browser through lib/portfolioApi.ts. eslint.config.mjs
 * enforces this.
 */
import { getSupabase } from "./supabaseLoader";
import {
  fetchMarketProductsClient,
  fetchNewestPricedAtClient,
} from "./clientMarketData";
import {
  applyGuardedPricesToSearchResults,
  missingProductIds,
  type NewestPricedAt,
  type ProductWithPrice,
} from "./priceFreshness";
import { logCaughtError } from "./logger";
import { rankBySearch } from "./productSearch";
import { formatDateOnly, formatInteger, roundToCents } from "./format";
import { USD_VIEW, currentPriceIn, purchasePriceIn, type MoneyView } from "./purchaseCurrency";
import type {
  HoldingWithProduct,
  PortfolioSummary,
  HoldingPerformance,
  ProductSearchResult,
} from "../components/Portfolio/types";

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
): Promise<Map<number, NewestPricedAt> | null> {
  const missing = missingProductIds(productsById, productIds);
  if (missing.length === 0) return new Map();
  // Scoped to the unmatched ids and shared with the catalog fallback, so the
  // paging is defined once. Null, as above: no verdict was reached.
  return fetchNewestPricedAtClient(missing).catch((error: unknown) => {
    logCaughtError("client_price_freshness_failed", error);
    return null;
  });
}

async function applyFreshPricesToSearchResults<T extends ProductSearchResult>(
  products: T[],
  productsById: Map<number, ProductWithPrice> | null
): Promise<T[]> {
  const missingRecordedAt = await fetchRecordedAtForMissing(
    productsById,
    products.map((product) => product.id)
  );
  return applyGuardedPricesToSearchResults(products, productsById, missingRecordedAt);
}

// ============================================
// Analytics & Calculations
// ============================================

/**
 * Calculate portfolio summary metrics, in the currency of `view`.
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
 *
 * Every amount is in whole cents and derived from the ones on screen, so a
 * visitor who adds up the page gets the same numbers.
 */
export function calculatePortfolioSummary(
  holdings: HoldingWithProduct[],
  view: MoneyView = USD_VIEW
): PortfolioSummary {
  let totalCostBasis = 0;
  let pricedCostBasis = 0;
  let pricedCurrentValue = 0;
  let pricedHoldings = 0;
  let unavailablePrices = 0;
  let convertedCosts: PortfolioSummary["converted_costs"] = null;
  const productIds = new Set<number>();
  const pricedProductIds = new Set<number>();

  for (const holding of holdings) {
    const { cost_basis, current_value, converted_at } = calculateHoldingPerformance(holding, view);

    totalCostBasis += cost_basis;
    if (current_value !== null) {
      pricedHoldings += 1;
      pricedCostBasis += cost_basis;
      pricedCurrentValue += current_value;
      pricedProductIds.add(holding.product_id);
    } else if (holding.products?.price_unavailable) {
      unavailablePrices += 1;
    }
    if (converted_at !== null) {
      convertedCosts ??= {
        paid_in: view.currency === "CAD" ? "USD" : "CAD",
        earliest_rate_date: null,
        at_latest_rate: false,
      };
      if (converted_at.basis === "earliest") convertedCosts.earliest_rate_date = converted_at.date;
      if (converted_at.basis === "latest") convertedCosts.at_latest_rate = true;
    }
    productIds.add(holding.product_id);
  }

  // Adding cents as binary fractions leaves a trace (0.1 + 0.2).
  totalCostBasis = roundToCents(totalCostBasis);
  pricedCostBasis = roundToCents(pricedCostBasis);
  pricedCurrentValue = roundToCents(pricedCurrentValue);

  // Null when holdings exist but none could be valued — "$0.00" would read as
  // a portfolio that lost everything. An empty portfolio really is worth zero.
  const currentValue =
    holdings.length > 0 && pricedHoldings === 0 ? null : pricedCurrentValue;
  const totalGainLoss =
    currentValue === null ? null : roundToCents(currentValue - pricedCostBasis);

  return {
    currency: view.currency,
    total_cost_basis: totalCostBasis,
    priced_cost_basis: pricedCostBasis,
    total_current_value: currentValue,
    total_gain_loss: totalGainLoss,
    total_gain_loss_percent: percentOf(totalGainLoss, pricedCostBasis),
    holdings_count: holdings.length,
    unpriced_holdings_count: holdings.length - pricedHoldings,
    unavailable_prices_count: unavailablePrices,
    unique_products_count: productIds.size,
    priced_products_count: pricedProductIds.size,
    converted_costs: convertedCosts,
  };
}

/** A return on something that was free is undefined, not 0%. */
function percentOf(gainLoss: number | null, costBasis: number): number | null {
  return gainLoss === null || costBasis <= 0 ? null : (gainLoss / costBasis) * 100;
}

/**
 * Calculate performance for a single holding, in the currency of `view`: the
 * value at the latest exchange rate, the cost as it was paid (purchaseCurrency.ts).
 */
export function calculateHoldingPerformance(
  holding: HoldingWithProduct,
  view: MoneyView = USD_VIEW
): HoldingPerformance {
  const paid = purchasePriceIn(holding, view);
  const costBasis = roundToCents(holding.quantity * paid.amount);
  const currentPrice = currentPriceIn(holding.products?.usd_price ?? null, view);
  const currentValue =
    currentPrice === null ? null : roundToCents(holding.quantity * currentPrice);
  const gainLoss = currentValue === null ? null : roundToCents(currentValue - costBasis);

  return {
    holding_id: holding.id,
    currency: view.currency,
    cost_basis: costBasis,
    current_value: currentValue,
    gain_loss: gainLoss,
    gain_loss_percent: percentOf(gainLoss, costBasis),
    purchase_price: paid.amount,
    converted_at: paid.convertedAt,
    current_price: currentPrice,
  };
}

/** A holding, or a product from the search. */
type Named = {
  products: {
    variant: string | null;
    sets: { name: string } | null;
    product_types: { name: string; label: string | null } | null;
  } | null;
};

/** "Surging Sparks Booster Box (Pokemon Center)": how the site names a held product. */
export function holdingName(holding: Named): string {
  const { title, detail } = holdingNameParts(holding);
  return detail ? `${title} ${detail}` : title;
}

/** "12 × Surging Sparks Booster Box, bought Aug 15, 2025": one of several purchases of a product. */
export function purchaseName(purchase: Named & Pick<HoldingWithProduct, "quantity" | "purchase_date">): string {
  return `${formatInteger(purchase.quantity)} × ${holdingName(purchase)}, bought ${formatDateOnly(purchase.purchase_date)}`;
}

/** The set, and the type with its variant, for a name on two lines. */
export function holdingNameParts({ products }: Named): { title: string; detail: string } {
  const type = products?.product_types?.label || products?.product_types?.name || "";
  const variant = products?.variant ? `(${products.variant})` : "";
  return {
    title: products?.sets?.name || "Unknown Set",
    detail: [type, variant].filter(Boolean).join(" "),
  };
}

// ============================================
// Product Search
// ============================================

/** A product with everything the search and the import matcher look at. */
export type CatalogProduct = ProductSearchResult & {
  active: boolean;
  sets: {
    name: string;
    code: string;
    release_date: string | null;
    era_number?: string | null;
    generations?: { name: string } | null;
  } | null;
};

const CATALOG_PAGE_SIZE = 1000; // PostgREST returns no more rows than this

/** Every product, by id. Rejects when it cannot be read; the caller logs that. */
async function fetchCatalog(): Promise<CatalogProduct[]> {
  const supabase = await getSupabase();
  const rows: CatalogProduct[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("products")
      .select(`
        id, usd_price, image_url, variant, active,
        sets ( name, code, release_date, era_number, generations ( name ) ),
        product_types ( name, label )
      `)
      .order("id", { ascending: true })
      .range(rows.length, rows.length + CATALOG_PAGE_SIZE - 1);
    // supabase-js returns a plain object, which the logger cannot describe.
    if (error) throw new Error(`${error.code || "no code"}: ${error.message}`);
    const page = (data || []) as unknown as CatalogProduct[];
    rows.push(...page);
    if (page.length < CATALOG_PAGE_SIZE) return rows;
  }
}

const SEARCH_RESULTS_MAX = 50;
/** A visitor wants the names first: do not keep them waiting for slow prices, see loadPrices. */
const PRICES_WAIT_MS = 5_000;

/** The products the site follows, and their prices when those come in time. */
async function fetchActiveCatalog() {
  const [catalog, productsById] = await Promise.all([
    fetchCatalog(),
    Promise.race([
      getFreshProductsById(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), PRICES_WAIT_MS)),
    ]),
  ]);
  return { catalog: catalog.filter((product) => product.active), productsById };
}

/** `total` counts every match; `products` stops at the best SEARCH_RESULTS_MAX. */
export type ProductSearchAnswer = { products: ProductSearchResult[]; total: number };

/**
 * Search products for adding to portfolio, best match first (./productSearch).
 * Products the site no longer follows are left out: they never get a price.
 *
 * Rejects when the search fails: an empty list would tell the visitor that the
 * product is not tracked.
 */
export async function searchProducts(query: string): Promise<ProductSearchAnswer> {
  if (query.trim().length < 2) return { products: [], total: 0 };
  const { catalog, productsById } = await fetchActiveCatalog();
  const matches = rankBySearch(catalog, query);
  return {
    products: await applyFreshPricesToSearchResults(matches.slice(0, SEARCH_RESULTS_MAX), productsById),
    total: matches.length,
  };
}

/**
 * The same products with their prices, however long those take. Products whose
 * price cannot be read still come back with `price_unavailable`.
 */
export async function loadPrices(products: ProductSearchResult[]): Promise<ProductSearchResult[]> {
  return applyFreshPricesToSearchResults(products, await getFreshProductsById());
}

/**
 * The catalog the Collectr import matches against, without the products the
 * site no longer follows. Rejects when it cannot be read, for the same reason
 * as searchProducts.
 */
export async function getAllProducts(): Promise<CatalogProduct[]> {
  const { catalog, productsById } = await fetchActiveCatalog();
  return applyFreshPricesToSearchResults(catalog, productsById);
}
