import { render, screen } from "@testing-library/react";
import ProductCard from "../cards/ProductCard";
import { formatMoney } from "../../../lib/format";
import type { Product } from "../types";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));
// Heavy children are irrelevant to formatting and pull in next/dynamic and Recharts.
jest.mock("../../MarketView/MiniSparkline", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/LazyPriceChart", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/ProductImage", () => ({ __esModule: true, default: () => null }));

beforeAll(() => {
  // jsdom has no IntersectionObserver; the card observes itself on mount.
  class NoopObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = NoopObserver;
});

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    usd_price: 1649.99,
    url: "https://example.com/p/1",
    price_recorded_at: "2026-09-25T04:12:00",
    last_updated: "2026-09-25T04:12:00.123456",
    sets: { name: "Test Set", code: "TST", release_date: "2026-09-26" },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns: null,
    ...overrides,
  };
}

const baseProps = {
  chartTimeframe: "3M" as const,
  selectedCurrency: "USD" as const,
  exchangeRate: 1.36,
  formatPrice: (price: number | null | undefined) => formatMoney(price, "USD"),
  onLoadChart: jest.fn(),
};

describe("ProductCard formatting", () => {
  it("flat: release date, Eastern timestamp with zone, grouped money", () => {
    render(<ProductCard {...baseProps} product={makeProduct()} viewMode="flat" />);
    expect(screen.getByText("Release: Sep 26, 2026")).toBeInTheDocument();
    expect(screen.getByText("Updated: Sep 25, 2026, 12:12 AM EDT")).toBeInTheDocument();
    expect(screen.getByText("$1,649.99")).toBeInTheDocument();
  });

  it("grouped with set as primary: release date in the meta line", () => {
    render(
      <ProductCard {...baseProps} product={makeProduct()} viewMode="grouped" showSetAsPrimary />
    );
    expect(screen.getByText(/Sep 26, 2026/)).toBeInTheDocument();
  });

  it("grouped: explains a withheld price (F096)", () => {
    render(
      <ProductCard
        {...baseProps}
        product={makeProduct({ usd_price: null, price_recorded_at: "2026-08-01T04:00:00" })}
        viewMode="grouped"
      />
    );
    // ReturnMetrics may also print "--", so do not use getByText here.
    expect(screen.getAllByText("--").length).toBeGreaterThan(0);
    expect(screen.getByText("No current price, last recorded Aug 1, 2026")).toBeInTheDocument();
  });

  it("grouped: never-priced product", () => {
    render(
      <ProductCard
        {...baseProps}
        product={makeProduct({ usd_price: null, price_recorded_at: null })}
        viewMode="grouped"
      />
    );
    expect(screen.getByText("No current price yet")).toBeInTheDocument();
  });

  it("grouped: claims no date when the last price date is unknown", () => {
    render(
      <ProductCard
        {...baseProps}
        product={makeProduct({ usd_price: null, price_recorded_at: undefined })}
        viewMode="grouped"
      />
    );
    expect(screen.getByText("No current price")).toBeInTheDocument();
  });

  it("flat: the note and the Updated line give one scrape the same day", () => {
    // 00:25 UTC is still the previous evening in Toronto.
    render(
      <ProductCard
        {...baseProps}
        product={makeProduct({
          usd_price: null,
          price_recorded_at: "2026-05-08T00:25:54",
          last_updated: "2026-05-08T00:25:54",
        })}
        viewMode="flat"
      />
    );
    expect(screen.getByText("No current price, last recorded May 7, 2026")).toBeInTheDocument();
    expect(screen.getByText("Updated: May 7, 2026, 8:25 PM EDT")).toBeInTheDocument();
  });
});
