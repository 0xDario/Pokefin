import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

jest.mock("next/dynamic", () => () => () => null);
jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchProductHistoryClient: jest.fn(),
  fetchVolumeMetrics: jest.fn(async () => ({})),
}));

import { fetchProductHistoryClient } from "../../../lib/clientMarketData";
import type { Product } from "../../ProductPrices/types";
import MarketView from "../MarketView";

// jsdom has no ResizeObserver; StickyHeaderTable uses one.
beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 19);

function product(returns: Product["returns"]): Product {
  return {
    id: 3,
    usd_price: 110,
    url: "https://example.test/product",
    last_updated: daysAgo(0),
    sets: { name: "Destined Rivals", code: "DRI", release_date: "2025-05-30" },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns,
  };
}

// No price recorded between 131 and 5 days ago.
beforeEach(() => {
  (fetchProductHistoryClient as jest.Mock).mockResolvedValue([
    { usd_price: 100, recorded_at: daysAgo(131) },
    { usd_price: 105, recorded_at: daysAgo(5) },
    { usd_price: 110, recorded_at: daysAgo(0) },
  ]);
});

async function cellsAfterOpeningChart(returns: Product["returns"]) {
  render(<MarketView initialProducts={[product(returns)]} initialExchangeRate={1} initialVolumeMetrics={{}} />);
  const row = screen.getByText("Booster Box").closest("tr")!;
  const before = within(row).getAllByRole("cell").map((cell) => cell.textContent);
  fireEvent.click(within(row).getByRole("button", { name: /show/i }));
  await waitFor(() => expect(screen.getByText("Price history")).toBeInTheDocument());
  return { before, after: within(row).getAllByRole("cell").map((cell) => cell.textContent) };
}

it("keeps a return the server withheld withheld when the chart is opened", async () => {
  const { before, after } = await cellsAfterOpeningChart(
    { "1D": 0, "7D": 3.03, "1M": null, "3M": null, "6M": null, "1Y": null }
  );
  expect(before).toEqual(expect.arrayContaining(["+3.03%", "--"]));
  expect(after.filter((text) => text?.includes("%"))).toEqual(before.filter((text) => text?.includes("%")));
});

it("still computes returns from the history when the server sent none", async () => {
  const { after } = await cellsAfterOpeningChart(null);
  expect(after).toContain("+10.00%");
});
