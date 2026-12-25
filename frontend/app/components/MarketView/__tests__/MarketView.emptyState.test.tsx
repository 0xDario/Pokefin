import { fireEvent, render, screen, waitFor } from "@testing-library/react";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("next/dynamic", () => () => () => null);
jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn().mockResolvedValue([]),
  fetchProductHistoryClient: jest.fn().mockResolvedValue([]),
  fetchVolumeMetrics: jest.fn().mockResolvedValue({}),
}));

import type { Product } from "../../ProductPrices/types";
import MarketView from "../MarketView";

// jsdom has neither; StickyHeaderTable and an opened row use them.
beforeAll(() => {
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

function product(id: number, setName: string): Product {
  return {
    id,
    usd_price: 100 + id,
    url: "https://example.test/product",
    last_updated: "2026-07-01T00:00:00",
    sets: { name: setName, code: "SET", release_date: "2026-06-01", generations: { id: 1, name: "Gen One" } },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns: null,
  };
}

const VOLUME = { 1: { units_sold_30d: 4, units_sold_prior_30d: 3 } };
const view = (products: Product[]) => (
  <MarketView initialProducts={products} initialVolumeMetrics={VOLUME} />
);
const searchBox = () => screen.getByPlaceholderText(/^Search by name/);

it("replaces the empty table with a way back to every product", async () => {
  render(view([product(1, "Alpha Set"), product(2, "Beta Set")]));
  expect(screen.getByRole("table")).toBeInTheDocument();

  // The age filter is not part of the search, and has to be cleared too.
  const age = screen.getByRole("option", { name: "All Ages" }).closest("select")!;
  const oldest = Array.from(age.options).at(-1)!.value;
  fireEvent.change(age, { target: { value: oldest } });
  fireEvent.change(searchBox(), { target: { value: "zzzz" } });
  await screen.findByText("No products match “zzzz”");
  expect(screen.queryByRole("table")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await screen.findByRole("table");
  expect(screen.getAllByText("Alpha Set").length).toBeGreaterThan(0);
  expect(searchBox()).toHaveValue("");
  expect(age).toHaveValue("all");
  expect(screen.queryByText(/No products match/)).toBeNull();
});

it("does not blame the filters when there is no catalog at all", async () => {
  render(view([]));
  await waitFor(() => expect(screen.queryByText("Loading products…")).toBeNull());
  expect(screen.queryByText(/No products match/)).toBeNull();
});
