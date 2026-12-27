/**
 * Tests for HoldingCard component
 *
 * These tests cover:
 * - Rendering with different holding data
 * - Currency formatting (USD and CAD)
 * - User interactions (edit and delete buttons)
 * - Performance display (gain/loss)
 */

jest.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: jest.fn() }) }));

import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import HoldingCard from "../cards/HoldingCard";
import type { HoldingWithProduct } from "../types";
import { USD_VIEW, type MoneyView } from "../../../lib/purchaseCurrency";

const CAD_VIEW: MoneyView = {
  currency: "CAD",
  latestRate: { rate: 1.36, date: "2026-09-25" },
  dailyRates: [["2024-01-01", 1.36]],
};

// Helper to create a mock HoldingWithProduct
function createMockHolding(overrides: Partial<{
  id: number;
  quantity: number;
  purchase_price_usd: number;
  current_price: number | null;
  set_name: string;
  product_type: string;
  product_label: string;
  variant: string | null;
  image_url: string | null;
  notes: string | null;
  purchase_currency: "USD" | "CAD";
  purchase_price_native: number | null;
  active: boolean;
  price_unavailable: boolean;
}> = {}): HoldingWithProduct {
  // Handle null explicitly for current_price, variant, and image_url —
  // `"x" in overrides` doesn't narrow `undefined` out of a Partial<> field,
  // so compare against undefined directly.
  const currentPrice = overrides.current_price !== undefined ? overrides.current_price : 75;
  const variant = overrides.variant !== undefined ? overrides.variant : "1st Edition";
  const imageUrl = overrides.image_url !== undefined ? overrides.image_url : "https://example.com/product.jpg";

  return {
    id: overrides.id ?? 1,
    portfolio_id: 1,
    product_id: 100,
    quantity: overrides.quantity ?? 2,
    purchase_price_usd: overrides.purchase_price_usd ?? 50,
    purchase_currency: overrides.purchase_currency,
    purchase_price_native: overrides.purchase_price_native,
    purchase_date: "2024-01-15",
    notes: overrides.notes ?? null,
    created_at: "2024-01-15T00:00:00Z",
    updated_at: "2024-01-15T00:00:00Z",
    products: {
      id: 100,
      usd_price: currentPrice,
      image_url: imageUrl,
      variant: variant,
      url: "https://example.com/product",
      active: overrides.active ?? true,
      price_unavailable: overrides.price_unavailable ?? false,
      sets: {
        id: 1,
        name: overrides.set_name ?? "Scarlet & Violet",
        code: "SV",
        release_date: "2023-03-31",
        expansion_type: "Expansion",
        generations: {
          id: 9,
          name: "Generation IX",
        },
      },
      product_types: {
        id: 1,
        name: "booster_box",
        label: overrides.product_label ?? overrides.product_type ?? "Booster Box",
      },
    },
  };
}

describe("HoldingCard", () => {
  const mockOnEdit = jest.fn();
  const mockOnDelete = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("Product information display", () => {
    it("should render the set name", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({ set_name: "151" })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("151")).toBeInTheDocument();
    });

    it("should render the product type with variant", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            product_type: "ETB",
            variant: "Pokemon Center",
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("ETB (Pokemon Center)")).toBeInTheDocument();
    });

    it("should render product type without variant when variant is null", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            product_type: "Booster Box",
            variant: null,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("Booster Box")).toBeInTheDocument();
    });

    const show = (holding: HoldingWithProduct) =>
      render(<HoldingCard view={USD_VIEW} holding={holding} onEdit={mockOnEdit} onDelete={mockOnDelete} />).container;

    it("should load the small picture, and only near the screen", () => {
      const img = show(createMockHolding({ image_url: "https://example.com/products/7.jpg" })).querySelector("img");
      expect(img).toHaveAttribute("src", "https://example.com/products/7_thumb.webp");
      expect(img).toHaveAttribute("loading", "lazy");
    });

    it("should lead to the product page with one tab stop, from the picture and the name", () => {
      const container = show(createMockHolding({ set_name: "Test Set", product_type: "Booster Box" }));
      const links = [...container.querySelectorAll('a[href="/product/100"]')];
      expect(links).toHaveLength(2);
      expect(links.filter((link) => link.getAttribute("tabindex") !== "-1")).toHaveLength(1);
      expect(screen.getByRole("link")).toHaveAccessibleName("Test Set Booster Box (1st Edition)");
      expect(links.flatMap((link) => [...link.querySelectorAll("button")])).toEqual([]);
    });

    it("should not link to a product without a page", () => {
      expect(show(createMockHolding({ active: false })).querySelector("a")).toBeNull();
    });

    it("should tell a price that did not load from one that does not exist", () => {
      show(createMockHolding({ current_price: null, price_unavailable: true }));
      expect(screen.getByText("Price not loaded")).toBeInTheDocument();
    });

    it("should display placeholder when image is null", () => {
      expect(show(createMockHolding({ image_url: null })).querySelector("img")).toBeNull();
    });
  });

  describe("Holding details display", () => {
    it("should display the quantity", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({ quantity: 1200 })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("Qty:")).toBeInTheDocument();
      expect(screen.getByText("1,200")).toBeInTheDocument();
    });

    it("should display the purchase price in USD", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({ purchase_price_usd: 125.5 })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText(/^Paid:/)).toBeInTheDocument();
      expect(screen.getByText("US$125.50")).toBeInTheDocument();
    });

    it("should display the purchase price in CAD", () => {
      render(
        <HoldingCard
          view={CAD_VIEW}
          holding={createMockHolding({ purchase_price_usd: 100 })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("C$136.00")).toBeInTheDocument();
    });
  });

  describe("Performance display", () => {
    it("should display market value", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            quantity: 2,
            current_price: 150,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("Market Value")).toBeInTheDocument();
      // 2 * 150 = 300
      expect(screen.getByText("US$300.00")).toBeInTheDocument();
    });

    it("should display positive gain/loss with green styling", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            quantity: 2,
            purchase_price_usd: 50,
            current_price: 100,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("Gain/Loss")).toBeInTheDocument();
      // Cost: 100, Value: 200, Gain: 100
      const gainElement = screen.getByText("+US$100.00").closest("p");
      expect(gainElement).toHaveClass("text-[var(--pf-gain-text)]");
    });

    it("should display negative gain/loss with red styling", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            quantity: 2,
            purchase_price_usd: 100,
            current_price: 50,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      // Cost: 200, Value: 100, Loss: -100
      // Negative values print the sign before the symbol.
      const lossElement = screen.getByText("-US$100.00").closest("p");
      expect(lossElement).toHaveClass("text-[var(--pf-loss-text)]");
    });

    it("shows no sign and no colour when the gain prints as zero", () => {
      const view: MoneyView = { currency: "CAD", latestRate: { rate: 1.4339, date: "2024-01-15" }, dailyRates: [] };
      render(
        <HoldingCard
          view={view}
          holding={createMockHolding({
            current_price: 60.01,
            purchase_price_usd: 60.011159,
            purchase_currency: "CAD",
            purchase_price_native: 86.05, // the suggested price: 60.01 * 1.4339 is 86.0483
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("C$172.10")).toBeInTheDocument();
      const gain = screen.getByText("C$0.00").closest("p");
      expect(gain).toHaveTextContent(/^C\$0\.00 \(0\.00%\)$/);
      expect(gain).toHaveClass("text-slate-900");
    });

    it("should display gain/loss percentage", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            quantity: 1,
            purchase_price_usd: 100,
            current_price: 150,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      // 50% gain
      expect(screen.getByText("(+50.00%)")).toBeInTheDocument();
    });
  });

  describe("User interactions", () => {
    it("names the icon buttons after the holding they act on", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({ set_name: "Prismatic Evolutions" })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByRole("button", { name: /^Edit 2 × Prismatic Evolutions .*, bought Jan 15, 2024$/ })).toBe(screen.getByTitle("Edit"));
      expect(screen.getByRole("button", { name: /^Delete 2 × Prismatic Evolutions .*, bought Jan 15, 2024$/ })).toBe(screen.getByTitle("Delete"));
    });

    it("should call onEdit with holding when edit button is clicked", () => {
      const holding = createMockHolding({ id: 42 });
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={holding}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      const editButton = screen.getByTitle("Edit");
      fireEvent.click(editButton);

      expect(mockOnEdit).toHaveBeenCalledTimes(1);
      expect(mockOnEdit).toHaveBeenCalledWith(holding);
    });

    it("should call onDelete with holding when delete button is clicked", () => {
      const holding = createMockHolding({ id: 99 });
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={holding}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      const deleteButton = screen.getByTitle("Delete");
      fireEvent.click(deleteButton);

      expect(mockOnDelete).toHaveBeenCalledTimes(1);
      expect(mockOnDelete).toHaveBeenCalledWith(holding);
    });

    it("should not call onEdit when delete button is clicked", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding()}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      const deleteButton = screen.getByTitle("Delete");
      fireEvent.click(deleteButton);

      expect(mockOnEdit).not.toHaveBeenCalled();
      expect(mockOnDelete).toHaveBeenCalledTimes(1);
    });

    it("should not call onDelete when edit button is clicked", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding()}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      const editButton = screen.getByTitle("Edit");
      fireEvent.click(editButton);

      expect(mockOnDelete).not.toHaveBeenCalled();
      expect(mockOnEdit).toHaveBeenCalledTimes(1);
    });
  });

  describe("Currency conversion", () => {
    it("should convert market value to CAD", () => {
      render(
        <HoldingCard
          view={CAD_VIEW}
          holding={createMockHolding({
            quantity: 1,
            current_price: 100,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      // 100 * 1.36 = 136
      expect(screen.getByText("C$136.00")).toBeInTheDocument();
    });
  });

  describe("Edge cases", () => {
    it("should render a missing current price as unknown, not worthless", () => {
      render(
        <HoldingCard
          view={USD_VIEW}
          holding={createMockHolding({
            quantity: 2,
            purchase_price_usd: 100,
            current_price: null,
          })}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getAllByText("--")).toHaveLength(2);
      expect(screen.queryByText("US$0.00")).not.toBeInTheDocument();
      expect(screen.queryByText("-US$200.00")).not.toBeInTheDocument();
    });

    it("should handle missing set name gracefully", () => {
      const holding = createMockHolding({
        id: 1,
        quantity: 1,
        purchase_price_usd: 50,
        current_price: 75,
      });
      // Set the sets to null
      holding.products.sets = null;

      render(
        <HoldingCard
          view={USD_VIEW}
          holding={holding}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      expect(screen.getByText("Unknown Set")).toBeInTheDocument();
    });

    it("should handle missing product type", () => {
      const holding = createMockHolding({
        id: 1,
        quantity: 1,
        purchase_price_usd: 50,
        current_price: 75,
      });
      holding.products.product_types = null;

      render(
        <HoldingCard
          view={USD_VIEW}
          holding={holding}
          onEdit={mockOnEdit}
          onDelete={mockOnDelete}
        />
      );

      // Should still render without crashing
      expect(screen.getByText("Qty:")).toBeInTheDocument();
    });
  });

  describe("What tells two purchases of one product apart", () => {
    const renderCard = (overrides: Parameters<typeof createMockHolding>[0], view: MoneyView = USD_VIEW) =>
      render(<HoldingCard holding={createMockHolding(overrides)} view={view} onEdit={mockOnEdit} onDelete={mockOnDelete} />);

    it("shows the purchase date and the note", () => {
      renderCard({ notes: "From my brother" });
      expect(screen.getByText("Jan 15, 2024")).toBeInTheDocument();
      expect(screen.getByText("From my brother")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Show the whole note" })).toBeNull();
    });

    it("folds a long note", () => {
      renderCard({ notes: "word ".repeat(40) });
      const button = screen.getByRole("button", { name: "Show the whole note" });
      expect(button).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(button);
      expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
    });

    it("shows exactly what was paid in CAD, and next to it when the page is in USD", () => {
      const paidInCad = { purchase_currency: "CAD", purchase_price_native: 129.99, purchase_price_usd: 95.581 } as const;
      const { unmount, container } = renderCard(paidInCad, CAD_VIEW);
      expect(container).toHaveTextContent("Paid: C$129.99 each");
      expect(container).not.toHaveTextContent("US$");
      unmount();
      const usd = renderCard(paidInCad);
      expect(usd.container).toHaveTextContent("Paid: US$95.58 each (C$129.99)");
    });

    it("shows no percentage for something that was free", () => {
      const { container } = renderCard({ purchase_price_usd: 0, quantity: 1 });
      expect(screen.getByText("+US$75.00")).toBeInTheDocument();
      expect(container).not.toHaveTextContent("%");
    });
  });
});
