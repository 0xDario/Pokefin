import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Product } from "../../ProductPrices/types";

jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));
jest.mock("../../../lib/clientMarketData", () => ({
  fetchVolumeMetrics: jest.fn(),
  fetchMarketProductsClient: jest.fn(),
  fetchProductHistoryClient: jest.fn(),
}));
jest.mock("../../ProductPrices/cards/ProductCard", () => ({
  __esModule: true,
  default: ({ unitsSold30d }: { unitsSold30d: number | null }) => <p>{`Sold ${unitsSold30d}`}</p>,
}));

import { fetchVolumeMetrics } from "../../../lib/clientMarketData";
import RecentlyReleased from "../RecentlyReleased";

const PRODUCTS: Product[] = [
  {
    id: 1,
    usd_price: 100,
    url: "https://example.test/1",
    last_updated: "2026-09-25T04:00:00",
    sets: { name: "New Set", code: "NEW", release_date: "2026-09-01" },
    returns: null,
  },
];

it("says that the sales figures could not be loaded, and loads them on another try", async () => {
  jest.mocked(fetchVolumeMetrics).mockRejectedValueOnce(new Error("57014"));
  await act(async () => render(<RecentlyReleased initialProducts={PRODUCTS} initialVolumeMetrics={{}} />));
  expect(screen.getByText("Sold null")).toBeInTheDocument();
  expect(screen.getByText("The sales figures could not be loaded.")).toBeInTheDocument();

  jest.mocked(fetchVolumeMetrics).mockResolvedValueOnce({ 1: { units_sold_30d: 7 } } as never);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.getByText("Sold 7")).toBeInTheDocument();
  expect(screen.queryByText("The sales figures could not be loaded.")).toBeNull();
});

it("says nothing when the server had them", () => {
  render(<RecentlyReleased initialProducts={PRODUCTS} initialVolumeMetrics={{ 1: { units_sold_30d: 7, units_sold_prior_30d: 5 } }} />);
  expect(screen.getByText("Sold 7")).toBeInTheDocument();
  expect(screen.queryByText(/could not be loaded/)).toBeNull();
});
