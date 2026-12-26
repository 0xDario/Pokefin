import { act, render } from "@testing-library/react";
import { pointer } from "../../../lib/testing/pointer";
import ProductCard from "../cards/ProductCard";
import { INTENT_DWELL_MS, resetIntentPrefetchForTests } from "../../IntentLink";
import type { Product } from "../types";

const mockPrefetch = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: mockPrefetch, push: jest.fn(), replace: jest.fn() }),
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
  onLoadChart: jest.fn(),
};

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  jest.clearAllMocks();
  resetIntentPrefetchForTests();
});

function restMouseOn(link: Element) {
  pointer("pointerover", link);
  act(() => { jest.advanceTimersByTime(INTENT_DWELL_MS); });
}

it.each(["flat", "grouped"] as const)("%s card: loads the product page on intent only, once", (viewMode) => {
  const { container } = render(<ProductCard {...baseProps} product={makeProduct()} viewMode={viewMode} />);
  expect(mockPrefetch).not.toHaveBeenCalled();

  const links = container.querySelectorAll<HTMLAnchorElement>('a[href="/product/1"]');
  expect(links).toHaveLength(2);
  restMouseOn(links[0]);
  expect(mockPrefetch.mock.calls).toEqual([["/product/1"]]);
  restMouseOn(links[1]);
  expect(mockPrefetch).toHaveBeenCalledTimes(1);
});
