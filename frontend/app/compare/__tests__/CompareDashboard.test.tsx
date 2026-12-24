import { render, screen, waitFor } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import { fetchLatestExchangeRateClient } from "../../lib/exchangeRate";
import { fetchMarketProductsClient } from "../../lib/clientMarketData";
import { logCaughtError } from "../../lib/logger";

jest.mock("../../lib/exchangeRate", () => ({ fetchLatestExchangeRateClient: jest.fn() }));
jest.mock("../../lib/clientMarketData", () => ({ fetchMarketProductsClient: jest.fn() }));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));

const rateMock = fetchLatestExchangeRateClient as jest.Mock;
const productsMock = fetchMarketProductsClient as jest.Mock;
const PRODUCTS = { "SKU-1": { sku: "SKU-1", marketPriceUsd: 10 } };
const RATE = { rate: 1.4, date: "2026-09-25T00:00:00" };

beforeEach(() => {
  jest.clearAllMocks();
  rateMock.mockResolvedValue({ rate: 1.3333, date: "2026-09-24T00:00:00" });
  productsMock.mockResolvedValue([]);
});

it("asks for nothing when the server supplied both", () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} initialExchangeRate={RATE} />);
  expect(screen.getByText(/1 USD = 1\.4000 CAD/)).toBeInTheDocument();
  expect(screen.queryByText(/Loading market data/)).toBeNull();
  expect(rateMock).not.toHaveBeenCalled();
  expect(productsMock).not.toHaveBeenCalled();
});

it("takes a catalog without skus for an answer", () => {
  render(<CompareDashboard initialMarketProducts={{}} initialExchangeRate={RATE} />);
  expect(productsMock).not.toHaveBeenCalled();
});

it("loads both in the browser when the server had neither", async () => {
  render(<CompareDashboard />);
  expect(screen.getByText(/Loading market data/)).toBeInTheDocument();
  expect(await screen.findByText(/1 USD = 1\.3333 CAD/)).toBeInTheDocument();
  expect(screen.queryByText(/Loading market data/)).toBeNull();
  expect(rateMock).toHaveBeenCalledTimes(1);
  expect(productsMock).toHaveBeenCalledTimes(1);
});

it("loads only the rate when that is all that is missing", async () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} />);
  await waitFor(() => expect(rateMock).toHaveBeenCalledTimes(1));
  expect(await screen.findByText(/1 USD = 1\.3333 CAD/)).toBeInTheDocument();
  expect(productsMock).not.toHaveBeenCalled();
});

it("names the search and the file field, and keeps the file field reachable by keyboard (F031)", () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} initialExchangeRate={RATE} />);
  expect(screen.getByRole("textbox", { name: "Search by SKU or title" })).toBeInTheDocument();
  // display:none would take it out of the tab order.
  expect(screen.getByLabelText(/^Upload Shopify CSV/)).toHaveClass("sr-only");
});

it("explains missing market prices without the backend's words (F103)", async () => {
  const cause = new Error("permission denied for table products");
  productsMock.mockRejectedValue(cause);
  render(<CompareDashboard initialExchangeRate={RATE} />);
  expect(
    await screen.findByText("We couldn't load current market prices. Refresh the page to try again.")
  ).toBeInTheDocument();
  expect(screen.queryByText(/permission denied|Supabase/)).toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith("compare_market_data_failed", cause);
});
