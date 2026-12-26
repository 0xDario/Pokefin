/**
 * Tests for portfolio library functions
 *
 * These tests cover:
 * - calculatePortfolioSummary with various holding combinations
 * - calculateHoldingPerformance gain/loss calculations
 */

// Mock supabase before importing portfolio module
jest.mock("../supabase", () => ({
  supabase: {
    from: jest.fn(),
  },
}));

import {
  calculatePortfolioSummary,
  calculateHoldingPerformance,
} from "../portfolio";
import type { HoldingWithProduct } from "../../components/Portfolio/types";
import { formatMoney } from "../format";
import { currentPriceIn, type MoneyView } from "../purchaseCurrency";

// Helper to create a mock HoldingWithProduct
function createMockHolding(overrides: Partial<{
  id: number;
  product_id: number;
  quantity: number;
  purchase_price_usd: number;
  purchase_date: string;
  current_price: number | null;
  set_name: string;
  product_type: string;
}>): HoldingWithProduct {
  // Handle null explicitly for current_price — `"x" in overrides` doesn't
  // narrow `undefined` out of a Partial<> field.
  const currentPrice = overrides.current_price !== undefined ? overrides.current_price : 15;

  return {
    id: overrides.id ?? 1,
    portfolio_id: 1,
    product_id: overrides.product_id ?? 100,
    quantity: overrides.quantity ?? 1,
    purchase_price_usd: overrides.purchase_price_usd ?? 10,
    purchase_date: overrides.purchase_date ?? "2024-01-01",
    notes: null,
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    products: {
      id: overrides.product_id ?? 100,
      usd_price: currentPrice,
      image_url: "https://example.com/image.jpg",
      variant: "Booster Box",
      url: "https://example.com/product",
      sets: {
        id: 1,
        name: overrides.set_name ?? "Test Set",
        code: "TST",
        release_date: "2023-01-01",
        expansion_type: "Expansion",
        generations: {
          id: 1,
          name: "Generation 1",
        },
      },
      product_types: {
        id: 1,
        name: "booster_box",
        label: overrides.product_type ?? "Booster Box",
      },
    },
  };
}

describe("portfolio library functions", () => {
  describe("calculatePortfolioSummary", () => {
    it("should return zero values for empty holdings array", () => {
      const result = calculatePortfolioSummary([]);

      expect(result).toEqual({
        currency: "USD",
        total_cost_basis: 0,
        priced_cost_basis: 0,
        total_current_value: 0,
        total_gain_loss: 0,
        total_gain_loss_percent: null,
        holdings_count: 0,
        unpriced_holdings_count: 0,
        unavailable_prices_count: 0,
        unique_products_count: 0,
        priced_products_count: 0,
        converted_costs: null,
      });
    });

    it("should calculate correct summary for a single holding with profit", () => {
      const holding = createMockHolding({
        quantity: 2,
        purchase_price_usd: 100,
        current_price: 150,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(200); // 2 * 100
      expect(result.total_current_value).toBe(300); // 2 * 150
      expect(result.total_gain_loss).toBe(100); // 300 - 200
      expect(result.total_gain_loss_percent).toBe(50); // (100/200) * 100
      expect(result.holdings_count).toBe(1);
      expect(result.unique_products_count).toBe(1);
    });

    it("should calculate correct summary for a single holding with loss", () => {
      const holding = createMockHolding({
        quantity: 3,
        purchase_price_usd: 100,
        current_price: 80,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(300); // 3 * 100
      expect(result.total_current_value).toBe(240); // 3 * 80
      expect(result.total_gain_loss).toBe(-60); // 240 - 300
      expect(result.total_gain_loss_percent).toBe(-20); // (-60/300) * 100
    });

    it("should calculate correct summary for multiple holdings", () => {
      const holdings = [
        createMockHolding({
          id: 1,
          product_id: 100,
          quantity: 2,
          purchase_price_usd: 50,
          current_price: 75,
        }),
        createMockHolding({
          id: 2,
          product_id: 101,
          quantity: 1,
          purchase_price_usd: 200,
          current_price: 180,
        }),
      ];

      const result = calculatePortfolioSummary(holdings);

      // First holding: cost = 100, value = 150, gain = 50
      // Second holding: cost = 200, value = 180, loss = -20
      expect(result.total_cost_basis).toBe(300);
      expect(result.total_current_value).toBe(330);
      expect(result.total_gain_loss).toBe(30);
      expect(result.total_gain_loss_percent).toBe(10); // (30/300) * 100
      expect(result.holdings_count).toBe(2);
      expect(result.unique_products_count).toBe(2);
    });

    it("should count unique products correctly with duplicate product IDs", () => {
      const holdings = [
        createMockHolding({
          id: 1,
          product_id: 100,
          quantity: 2,
          purchase_price_usd: 50,
          current_price: 60,
        }),
        createMockHolding({
          id: 2,
          product_id: 100, // Same product ID
          quantity: 1,
          purchase_price_usd: 55,
          current_price: 60,
        }),
        createMockHolding({
          id: 3,
          product_id: 101, // Different product
          quantity: 1,
          purchase_price_usd: 100,
          current_price: 120,
        }),
      ];

      const result = calculatePortfolioSummary(holdings);

      expect(result.holdings_count).toBe(3);
      expect(result.unique_products_count).toBe(2); // Only 2 unique products
    });

    it("should report an unknown valuation when any current price is missing", () => {
      const holding = createMockHolding({
        quantity: 2,
        purchase_price_usd: 100,
        current_price: null,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(200);
      expect(result.total_current_value).toBeNull();
      expect(result.total_gain_loss).toBeNull();
      expect(result.total_gain_loss_percent).toBeNull();
    });

    it("should handle zero cost basis (avoid division by zero)", () => {
      const holding = createMockHolding({
        quantity: 1,
        purchase_price_usd: 0,
        current_price: 50,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(0);
      expect(result.total_current_value).toBe(50);
      expect(result.total_gain_loss).toBe(50);
      expect(result.total_gain_loss_percent).toBeNull(); // Undefined, not 0%
    });

    it("should handle break-even scenario", () => {
      const holding = createMockHolding({
        quantity: 5,
        purchase_price_usd: 100,
        current_price: 100,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(500);
      expect(result.total_current_value).toBe(500);
      expect(result.total_gain_loss).toBe(0);
      expect(result.total_gain_loss_percent).toBe(0);
    });

    it("should calculate correctly for high quantity holdings", () => {
      const holding = createMockHolding({
        quantity: 1000,
        purchase_price_usd: 10.5,
        current_price: 12.75,
      });

      const result = calculatePortfolioSummary([holding]);

      expect(result.total_cost_basis).toBe(10500);
      expect(result.total_current_value).toBe(12750);
      expect(result.total_gain_loss).toBeCloseTo(2250, 2);
      expect(result.total_gain_loss_percent).toBeCloseTo(21.43, 2);
    });
  });

  describe("calculateHoldingPerformance", () => {
    it("should calculate positive performance correctly", () => {
      const holding = createMockHolding({
        id: 42,
        quantity: 3,
        purchase_price_usd: 100,
        current_price: 150,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.holding_id).toBe(42);
      expect(result.cost_basis).toBe(300); // 3 * 100
      expect(result.current_value).toBe(450); // 3 * 150
      expect(result.gain_loss).toBe(150); // 450 - 300
      expect(result.gain_loss_percent).toBe(50); // (150/300) * 100
      expect(result.purchase_price).toBe(100);
      expect(result.current_price).toBe(150);
    });

    it("should calculate negative performance correctly", () => {
      const holding = createMockHolding({
        id: 7,
        quantity: 2,
        purchase_price_usd: 200,
        current_price: 150,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.holding_id).toBe(7);
      expect(result.cost_basis).toBe(400);
      expect(result.current_value).toBe(300);
      expect(result.gain_loss).toBe(-100);
      expect(result.gain_loss_percent).toBe(-25);
      expect(result.purchase_price).toBe(200);
      expect(result.current_price).toBe(150);
    });

    it("should handle break-even performance", () => {
      const holding = createMockHolding({
        quantity: 5,
        purchase_price_usd: 50,
        current_price: 50,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.cost_basis).toBe(250);
      expect(result.current_value).toBe(250);
      expect(result.gain_loss).toBe(0);
      expect(result.gain_loss_percent).toBe(0);
    });

    it("should keep performance unknown when the current price is missing", () => {
      const holding = createMockHolding({
        quantity: 2,
        purchase_price_usd: 100,
        current_price: null,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.cost_basis).toBe(200);
      expect(result.current_value).toBeNull();
      expect(result.gain_loss).toBeNull();
      expect(result.gain_loss_percent).toBeNull();
      expect(result.current_price).toBeNull();
    });

    it("should handle zero purchase price (avoid division by zero)", () => {
      const holding = createMockHolding({
        quantity: 1,
        purchase_price_usd: 0,
        current_price: 100,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.cost_basis).toBe(0);
      expect(result.current_value).toBe(100);
      expect(result.gain_loss).toBe(100);
      expect(result.gain_loss_percent).toBeNull(); // Undefined, not 0%
    });

    it("should handle single quantity holding", () => {
      const holding = createMockHolding({
        quantity: 1,
        purchase_price_usd: 75,
        current_price: 90,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.cost_basis).toBe(75);
      expect(result.current_value).toBe(90);
      expect(result.gain_loss).toBe(15);
      expect(result.gain_loss_percent).toBe(20);
    });

    it("should handle decimal prices correctly", () => {
      const holding = createMockHolding({
        quantity: 4,
        purchase_price_usd: 25.5,
        current_price: 30.25,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.cost_basis).toBe(102); // 4 * 25.5
      expect(result.current_value).toBe(121); // 4 * 30.25
      expect(result.gain_loss).toBeCloseTo(19, 2);
      expect(result.gain_loss_percent).toBeCloseTo(18.63, 2);
    });

    it("should handle large percentage gains", () => {
      const holding = createMockHolding({
        quantity: 1,
        purchase_price_usd: 10,
        current_price: 100,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.gain_loss).toBe(90);
      expect(result.gain_loss_percent).toBe(900); // 10x increase
    });

    it("should handle large percentage losses", () => {
      const holding = createMockHolding({
        quantity: 1,
        purchase_price_usd: 100,
        current_price: 5,
      });

      const result = calculateHoldingPerformance(holding);

      expect(result.gain_loss).toBe(-95);
      expect(result.gain_loss_percent).toBe(-95);
    });
  });

  describe("in Canadian dollars", () => {
    const view: MoneyView = {
      currency: "CAD",
      latestRate: { rate: 1.4377, date: "2026-12-23" },
      dailyRates: [["2025-07-04", 1.36], ["2026-01-15", 1.3888], ["2026-01-16", 1.39]],
    };
    const at14339: MoneyView = { ...view, latestRate: { rate: 1.4339, date: "2026-12-24" } };
    const bought = (purchase_date: string, price: Partial<HoldingWithProduct>) => ({
      ...createMockHolding({ quantity: 2, purchase_price_usd: 300, current_price: 367.936 }),
      purchase_date,
      ...price,
    });

    // The case of bug portfolio-2.
    it("converts a cost in USD at the rate of the purchase date, and the value at the latest", () => {
      const result = calculatePortfolioSummary([bought("2026-01-15", {})], view);
      expect(result.total_cost_basis).toBeCloseTo(833.28, 2);
      expect(result.total_current_value).toBeCloseTo(1057.96, 2);
      expect(result.total_gain_loss_percent).toBeCloseTo(26.96, 2);
      expect(result.converted_costs).toEqual({ paid_in: "USD", earliest_rate_date: null, at_latest_rate: false });
    });

    it("uses the amount itself for a cost in CAD", () => {
      const paid = { purchase_currency: "CAD", purchase_price_native: 129.99, purchase_price_usd: 93.6 } as const;
      const result = calculatePortfolioSummary([bought("2026-01-15", paid)], view);
      expect(result.total_cost_basis).toBe(259.98);
      expect(result.converted_costs).toBeNull();
      // On a page in USD it is the amount the database converted.
      const usd = calculatePortfolioSummary([bought("2026-01-15", paid)], { ...view, currency: "USD" });
      expect(usd.total_cost_basis).toBe(187.2);
      expect(usd.converted_costs).toEqual({ paid_in: "CAD", earliest_rate_date: null, at_latest_rate: false });
    });

    // The dialog suggests the current price in CAD, rounded to cents: US$60.01 is C$86.05.
    it("shows no gain on a holding that was just added at its suggested price", () => {
      const justAdded = [60.01, 177.12, 170.07, 299.99].flatMap((usd) =>
        [1, 10].map((quantity) => {
          const cad = currentPriceIn(usd, at14339)!;
          return {
            ...createMockHolding({ quantity, current_price: usd, purchase_price_usd: Number((cad / 1.4339).toFixed(6)) }),
            purchase_date: "2026-12-24",
            purchase_currency: "CAD" as const,
            purchase_price_native: cad,
          };
        })
      );
      expect(justAdded[0].purchase_price_native).toBe(86.05);
      for (const view of [at14339, { ...at14339, currency: "USD" as const }]) {
        for (const holding of justAdded) {
          expect(calculateHoldingPerformance(holding, view)).toMatchObject({ gain_loss: 0, gain_loss_percent: 0 });
        }
        expect(calculatePortfolioSummary(justAdded, view)).toMatchObject({ total_gain_loss: 0, total_gain_loss_percent: 0 });
      }
    });

    it("prints amounts that add up", () => {
      const cents = (text: string) => Number(text.replace(/[^\d-]/g, ""));
      const printed = (value: number | null) => cents(formatMoney(value, "CAD"));
      const holdings = Array.from({ length: 400 }, (_, i) =>
        createMockHolding({
          id: i,
          quantity: (i % 4) + 1,
          purchase_price_usd: 5 + i * 0.77,
          purchase_date: i % 2 ? "2026-01-15" : "2026-01-16",
          current_price: 4 + i * 0.93,
        })
      );
      let costs = 0;
      let values = 0;
      for (const holding of holdings) {
        const one = calculateHoldingPerformance(holding, at14339);
        expect(printed(one.gain_loss)).toBe(printed(one.current_value) - printed(one.cost_basis));
        // What the card says one unit cost, times the quantity.
        expect(printed(one.cost_basis)).toBe(holding.quantity * printed(one.purchase_price));
        costs += printed(one.cost_basis);
        values += printed(one.current_value);
      }
      const total = calculatePortfolioSummary(holdings, at14339);
      expect(printed(total.total_cost_basis)).toBe(costs);
      expect(printed(total.total_current_value)).toBe(values);
      expect(printed(total.total_gain_loss)).toBe(values - costs);
    });

    it("keeps every decimal of a price that was entered", () => {
      const three = createMockHolding({ quantity: 3, purchase_price_usd: 33.3333, current_price: 40 });
      expect(calculateHoldingPerformance(three).cost_basis).toBe(100);
    });

    it("reports purchases before the first known rate", () => {
      const result = calculatePortfolioSummary([bought("2026-01-15", {}), bought("2024-01-15", {})], view);
      expect(result.total_cost_basis).toBeCloseTo(833.28 + 600 * 1.36, 2);
      expect(result.converted_costs?.earliest_rate_date).toBe("2025-07-04");
    });

    it("reports that today's rate was used when the past ones could not be read", () => {
      const result = calculatePortfolioSummary([bought("2026-01-15", {})], { ...view, dailyRates: [] });
      expect(result.total_cost_basis).toBeCloseTo(862.62, 2);
      expect(result.converted_costs?.at_latest_rate).toBe(true);
    });
  });
});
