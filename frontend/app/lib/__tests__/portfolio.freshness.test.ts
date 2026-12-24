/**
 * Tests for the price-freshness guard where it meets real portfolio data.
 *
 * The pure helpers (isPriceFresh, getFreshUsdPrice) are covered in
 * marketPulse.test.ts. What is covered here is the integration points those
 * tests cannot reach: what the guard does to a portfolio that is only
 * partially priced, and what it does to a holding the market summaries do not
 * describe at all.
 */

jest.mock("../supabase", () => ({ supabase: {} }));

jest.mock("../clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchNewestPricedAtClient: jest.fn(),
}));

jest.mock("../logger", () => ({ logCaughtError: jest.fn() }));

import { calculatePortfolioSummary } from "../portfolio";
import type { HoldingWithProduct } from "../../components/Portfolio/types";

function makeHolding(
  overrides: Partial<{
    id: number;
    product_id: number;
    quantity: number;
    purchase_price_usd: number;
    purchase_date: string;
    usd_price: number | null;
  }> = {}
): HoldingWithProduct {
  const usdPrice =
    overrides.usd_price !== undefined ? overrides.usd_price : 100;
  return {
    id: overrides.id ?? 1,
    portfolio_id: 1,
    product_id: overrides.product_id ?? 100,
    quantity: overrides.quantity ?? 1,
    purchase_price_usd: overrides.purchase_price_usd ?? 50,
    purchase_date: overrides.purchase_date ?? "2020-01-01",
    notes: null,
    created_at: "2020-01-01T00:00:00Z",
    updated_at: "2020-01-01T00:00:00Z",
    products: {
      id: overrides.product_id ?? 100,
      usd_price: usdPrice,
      image_url: null,
      variant: null,
      url: "https://example.com/product",
      sets: {
        id: 1,
        name: "Test Set",
        code: "TST",
        release_date: "2020-01-01",
        expansion_type: "Expansion",
        generations: { id: 1, name: "Generation 1" },
      },
      product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    },
  } as HoldingWithProduct;
}

describe("calculatePortfolioSummary with a partially priced portfolio", () => {
  it("values the priced holdings and counts the rest instead of blanking everything", () => {
    const holdings = [
      makeHolding({
        id: 1,
        product_id: 1,
        quantity: 2,
        purchase_price_usd: 100,
        usd_price: 150,
      }),
      makeHolding({
        id: 2,
        product_id: 2,
        quantity: 1,
        purchase_price_usd: 80,
        usd_price: null,
      }),
    ];

    const result = calculatePortfolioSummary(holdings);

    // 2 x 150 valued; the unpriced holding contributes nothing but is counted.
    expect(result.total_current_value).toBe(300);
    expect(result.unpriced_holdings_count).toBe(1);
    expect(result.holdings_count).toBe(2);
    // Cost basis still covers everything the user paid…
    expect(result.total_cost_basis).toBe(280);
    // ...but gain/loss is measured only against what could be valued, or the
    // unpriced holding's $80 would show up as an $80 loss.
    expect(result.priced_cost_basis).toBe(200);
    expect(result.total_gain_loss).toBe(100);
    expect(result.total_gain_loss_percent).toBe(50);
  });

  it("reports an unknown valuation only when nothing at all could be priced", () => {
    const result = calculatePortfolioSummary([
      makeHolding({ id: 1, product_id: 1, usd_price: null }),
      makeHolding({ id: 2, product_id: 2, usd_price: null }),
    ]);

    expect(result.total_current_value).toBeNull();
    expect(result.total_gain_loss).toBeNull();
    expect(result.total_gain_loss_percent).toBeNull();
    expect(result.unpriced_holdings_count).toBe(2);
  });
});
