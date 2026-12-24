// Core types for Portfolio components

export interface Portfolio {
  id: number;
  user_id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface Holding {
  id: number;
  portfolio_id: number;
  product_id: number;
  quantity: number;
  purchase_price_usd: number;
  purchase_date: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface PortfolioLot {
  id: number;
  holding_id: number;
  quantity: number;
  purchase_price_usd: number;
  purchase_date: string;
  notes: string | null;
  created_at: string;
}

// Product data joined with holding
export interface HoldingProduct {
  id: number;
  usd_price: number | null;
  price_recorded_at?: string | null;
  image_url: string | null;
  variant: string | null;
  url: string;
  sets: {
    id: number;
    name: string;
    code: string;
    release_date: string | null;
    expansion_type: string | null;
    generations: {
      id: number;
      name: string;
    } | null;
  } | null;
  product_types: {
    id: number;
    name: string;
    label: string | null;
  } | null;
}

// Joined holding with product data for display
export interface HoldingWithProduct extends Holding {
  products: HoldingProduct;
}

// Body of POST /api/portfolio/holdings and one row of POST /api/portfolio/import.
// No portfolio_id: the server resolves the caller's portfolio from the session.
export interface NewHoldingInput {
  product_id: number;
  quantity: number;
  purchase_price_usd: number;
  purchase_date: string;
  notes: string | null;
  // Minted by the CALLER once per distinct submission and reused on retry, so
  // a retried request dedupes on portfolio_holdings_idem_uidx (migration 0003).
  client_idempotency_key: string;
}

// Holding update data
export interface UpdateHolding {
  quantity?: number;
  purchase_price_usd?: number;
  purchase_date?: string;
  notes?: string | null;
}

// Portfolio summary metrics
export interface PortfolioSummary {
  total_cost_basis: number;
  // Cost basis of the priced holdings only — the denominator gain/loss is
  // measured against, so that excluding an unpriced holding from the value
  // does not also read as a loss the size of what it cost.
  priced_cost_basis: number;
  // Value of the holdings that could be priced. Null only when none could be;
  // see calculatePortfolioSummary.
  total_current_value: number | null;
  total_gain_loss: number | null;
  total_gain_loss_percent: number | null;
  holdings_count: number;
  // How many of holdings_count have no current price. Non-zero means the
  // valuation above covers only part of the portfolio and must say so.
  unpriced_holdings_count: number;
  unique_products_count: number;
}

// Individual holding performance metrics
export interface HoldingPerformance {
  holding_id: number;
  cost_basis: number;
  current_value: number | null;
  gain_loss: number | null;
  gain_loss_percent: number | null;
  purchase_price: number;
  current_price: number | null;
}

// Historical portfolio value point
export interface PortfolioHistoryPoint {
  date: string;
  // Value of the products that could be priced on this date; null when none
  // could be. Read it with priced_products/held_products, which say how much
  // of the portfolio the number actually covers.
  value: number | null;
  priced_products?: number;
  held_products?: number;
}

// Allocation breakdown
export interface AllocationItem {
  name: string;
  value: number;
  percentage: number;
  color?: string;
}

// Chart timeframe options
/** "session-expired" is a 401: only signing in again helps, a retry does not. */
export type PortfolioHistoryError = "failed" | "session-expired";

export type PortfolioTimeframe = "7D" | "1M" | "3M" | "6M" | "1Y" | "ALL";

// Sort options for holdings
export type HoldingSortBy = "name" | "value" | "gain_loss" | "gain_loss_percent" | "purchase_date";
export type HoldingSortDirection = "asc" | "desc";

// Product search result for adding holdings
export interface ProductSearchResult {
  id: number;
  usd_price: number | null;
  price_recorded_at?: string | null;
  image_url: string | null;
  variant: string | null;
  sets: {
    name: string;
    code: string;
  } | null;
  product_types: {
    name: string;
    label: string | null;
  } | null;
}

// Collectr CSV Import types
export interface CollectrCSVRow {
  portfolioName: string;
  category: string;
  set: string;
  productName: string;
  cardNumber: string;
  rarity: string;
  variance: string;
  grade: string;
  cardCondition: string;
  averageCostPaid: number;
  quantity: number;
  marketPrice: number;
  priceOverride: number;
  watchlist: boolean;
  dateAdded: string;
  notes: string;
}

export interface ImportMatchResult {
  csvRow: CollectrCSVRow;
  matchedProduct: ProductSearchResult | null;
  matchConfidence: "exact" | "high" | "low" | "none";
  importStatus: "pending" | "imported" | "skipped" | "error";
  unmatchedReason?: string;
  errorMessage?: string;
  // Minted once when the CSV is parsed (processCollectrImport). A retry of the
  // same preview reuses it; parsing the file again mints a new one.
  idempotencyKey?: string;
}

export interface ImportSummary {
  total: number;
  matched: number;
  unmatched: number;
  imported: number;
  skipped: number;
  errors: number;
}
