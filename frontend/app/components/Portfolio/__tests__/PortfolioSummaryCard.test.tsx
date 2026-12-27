/**
 * Tests for PortfolioSummaryCard component
 *
 * These tests cover:
 * - Rendering with different summary data
 * - Currency formatting (USD and CAD)
 * - Positive/negative gain/loss styling
 * - Holdings and products count display
 */

import React from "react";
import { render, screen } from "@testing-library/react";
import PortfolioSummaryCard from "../shared/PortfolioSummaryCard";
import type { PortfolioSummary } from "../types";

// Helper to create mock summary data
function createMockSummary(overrides: Partial<PortfolioSummary> = {}): PortfolioSummary {
  return {
    currency: "USD",
    total_cost_basis: 1000,
    priced_cost_basis: 1000,
    total_current_value: 1200,
    total_gain_loss: 200,
    total_gain_loss_percent: 20,
    holdings_count: 5,
    unpriced_holdings_count: 0,
    unavailable_prices_count: 0,
    unique_products_count: 3,
    priced_products_count: 3,
    converted_costs: null,
    ...overrides,
  };
}

describe("PortfolioSummaryCard", () => {
  describe("Basic rendering", () => {
    it("should render the Portfolio Summary heading", () => {
      render(<PortfolioSummaryCard summary={createMockSummary()} />);

      expect(screen.getByText("Portfolio Summary")).toBeInTheDocument();
    });

    it("should render all summary labels", () => {
      render(<PortfolioSummaryCard summary={createMockSummary()} />);

      expect(screen.getByText("Total Value")).toBeInTheDocument();
      expect(screen.getByText("Cost Basis")).toBeInTheDocument();
      expect(screen.getByText("Unrealized G/L")).toBeInTheDocument();
      expect(screen.getByText("ROI")).toBeInTheDocument();
    });

    it("should display holdings count", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ holdings_count: 10 })} />);

      expect(screen.getByText("10 holdings")).toBeInTheDocument();
    });

    it("should separate the thousands of a full portfolio", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ holdings_count: 1000, unpriced_holdings_count: 0 })} />);

      expect(screen.getByText("1,000 holdings")).toBeInTheDocument();
    });

    it("should display unique products count", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ unique_products_count: 7 })} />);

      expect(screen.getByText("7 unique products")).toBeInTheDocument();
    });

    it("should use singular 'holding' for count of 1", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ holdings_count: 1 })} />);

      expect(screen.getByText("1 holding")).toBeInTheDocument();
    });

    it("should use singular 'product' for count of 1", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ unique_products_count: 1 })} />);

      expect(screen.getByText("1 unique product")).toBeInTheDocument();
    });
  });

  describe("USD Currency formatting", () => {
    it("should display total value in USD by default", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_current_value: 1500.5 })}
        />
      );

      expect(screen.getByText("US$1,500.50")).toBeInTheDocument();
    });

    it("should display cost basis in USD", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_cost_basis: 999.99 })}
        />
      );

      expect(screen.getByText("US$999.99")).toBeInTheDocument();
    });

    it("should format large values with commas", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_current_value: 1234567.89 })}
        />
      );

      expect(screen.getByText("US$1,234,567.89")).toBeInTheDocument();
    });
  });

  describe("CAD Currency formatting", () => {
    it("labels the amounts of a summary in CAD, without converting them", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ currency: "CAD", total_current_value: 136 })} />);
      expect(screen.getByText("C$136.00")).toBeInTheDocument();
      expect(screen.getByText("+C$200.00")).toBeInTheDocument();
      expect(screen.queryByText(/US\$/)).toBeNull();
    });
  });

  describe("How costs were converted", () => {
    const note = (converted_costs: PortfolioSummary["converted_costs"]) => {
      const { container } = render(<PortfolioSummaryCard summary={createMockSummary({ converted_costs })} />);
      return container.textContent;
    };
    const base = { paid_in: "USD", earliest_rate_date: null, at_latest_rate: false } as const;

    it("says nothing when everything was paid in the currency on screen", () => {
      expect(note(null)).not.toMatch(/converted/);
    });
    it("names the purchase date's rate", () => {
      const text = note(base);
      expect(text).toContain("What you paid in USD is converted at the exchange rate of the purchase date.");
      expect(text).not.toContain("Our rates start");
    });
    it("says so for purchases before the first known rate", () => {
      expect(note({ ...base, earliest_rate_date: "2025-07-04" })).toContain(
        "Our rates start on Jul 4, 2025, so earlier purchases use the rate of that day."
      );
    });
    it("says so when it had to use today's rate", () => {
      expect(note({ ...base, at_latest_rate: true })).toContain("is converted at today's rate for now.");
    });
  });

  describe("Positive gain/loss display", () => {
    it("should display positive gain with + prefix", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_gain_loss: 500,
            total_gain_loss_percent: 25,
          })}
        />
      );

      expect(screen.getByText("+US$500.00")).toBeInTheDocument();
    });

    it("should display positive ROI with + prefix", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_gain_loss_percent: 33.33 })}
        />
      );

      expect(screen.getByText("+33.33%")).toBeInTheDocument();
    });

    it("should apply green styling for positive gains", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_gain_loss: 100 })}
        />
      );

      // Find the gain/loss value element - it should have green text class
      const gainLossValue = screen.getByText("+US$100.00");
      expect(gainLossValue).toHaveClass("text-[var(--pf-gain-text)]");
    });
  });

  describe("Negative gain/loss display", () => {
    it("should display negative loss with negative currency format", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_gain_loss: -300,
            total_gain_loss_percent: -15,
          })}
        />
      );

      // Negative values print the sign before the symbol.
      expect(screen.getByText("-US$300.00")).toBeInTheDocument();
    });

    it("should display negative ROI", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_gain_loss: -100,
            total_gain_loss_percent: -12.5
          })}
        />
      );

      expect(screen.getByText("-12.50%")).toBeInTheDocument();
    });

    it("should apply red styling for negative losses", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_gain_loss: -100,
            total_gain_loss_percent: -10
          })}
        />
      );

      // Find the gain/loss value element - it should have red text class
      const lossValue = screen.getByText("-US$100.00");
      expect(lossValue).toHaveClass("text-[var(--pf-loss-text)]");
    });
  });

  describe("Zero/break-even display", () => {
    it("shows no gain and no loss without a sign", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_gain_loss: 0,
            total_gain_loss_percent: 0,
          })}
        />
      );

      for (const text of ["US$0.00", "0.00%"]) {
        expect(screen.getByText(text)).toHaveClass("text-slate-900");
      }
    });

    it("gives a return that rounds to zero no sign and no colour, next to a small loss", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_gain_loss: -0.01, total_gain_loss_percent: -0.0002 })}
        />
      );

      expect(screen.getByText("-US$0.01")).toHaveClass("text-[var(--pf-loss-text)]");
      expect(screen.getByText("0.00%")).toHaveClass("text-slate-900");
    });
  });

  describe("Without any current price", () => {
    const none = { total_current_value: null, total_gain_loss: null, total_gain_loss_percent: null, priced_cost_basis: 0, priced_products_count: 0, unpriced_holdings_count: 5 };

    it("shows what everything cost, not a cost of 0", () => {
      render(<PortfolioSummaryCard summary={createMockSummary(none)} />);
      expect(screen.getByText("US$1,000.00")).toBeInTheDocument();
      expect(screen.getByText("0 of 5 priced")).toBeInTheDocument();
      expect(screen.queryByText(/US\$0\.00|total$/)).not.toBeInTheDocument();
    });

    it("says when that is because the prices did not load", () => {
      render(<PortfolioSummaryCard summary={createMockSummary({ ...none, unavailable_prices_count: 5 })} />);
      expect(screen.getByText("Prices not loaded")).toBeInTheDocument();
      expect(screen.queryByText(/priced$/)).not.toBeInTheDocument();
    });
  });

  describe("Edge cases", () => {
    it("should render an unknown valuation as dashes, not as a total loss", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_current_value: null,
            total_gain_loss: null,
            total_gain_loss_percent: null,
          })}
        />
      );

      expect(screen.getAllByText("--")).toHaveLength(3);
      expect(screen.queryByText("US$0.00")).not.toBeInTheDocument();
      expect(screen.queryByText("-100.00%")).not.toBeInTheDocument();
    });

    it("should handle zero values for all fields", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({
            total_cost_basis: 0,
            total_current_value: 0,
            total_gain_loss: 0,
            total_gain_loss_percent: 0,
            holdings_count: 0,
            unique_products_count: 0,
          })}
        />
      );

      expect(screen.getByText("0 holdings")).toBeInTheDocument();
      expect(screen.getByText("0 unique products")).toBeInTheDocument();
    });

    it("should handle very small decimal values", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_current_value: 0.01 })}
        />
      );

      expect(screen.getByText("US$0.01")).toBeInTheDocument();
    });

    it("should handle very large percentage gains", () => {
      render(
        <PortfolioSummaryCard
          summary={createMockSummary({ total_gain_loss_percent: 999.99 })}
        />
      );

      expect(screen.getByText("+999.99%")).toBeInTheDocument();
    });
  });
});
