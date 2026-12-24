import { render as baseRender, screen, waitForElementToBeRemoved } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import { fetchMarketProductsClient } from "../../lib/clientMarketData";
import { logCaughtError } from "../../lib/logger";
import { currencyWrapper } from "../../lib/testing/currency";

jest.mock("../../lib/clientMarketData", () => ({ fetchMarketProductsClient: jest.fn() }));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));

const productsMock = fetchMarketProductsClient as jest.Mock;
const PRODUCTS = { "SKU-1": { sku: "SKU-1", marketPriceUsd: 10 } };
const render = (ui: React.ReactElement) => baseRender(ui, { wrapper: currencyWrapper("CAD", 1.4) });

beforeEach(() => {
  jest.clearAllMocks();
  productsMock.mockResolvedValue([]);
});

it("asks for nothing when the server supplied the catalog", () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} />);
  expect(screen.getByText(/1 USD = 1\.4000 CAD/)).toBeInTheDocument();
  expect(screen.queryByText(/Loading market data/)).toBeNull();
  expect(productsMock).not.toHaveBeenCalled();
});

it("takes a catalog without skus for an answer", () => {
  render(<CompareDashboard initialMarketProducts={{}} />);
  expect(productsMock).not.toHaveBeenCalled();
});

it("loads the catalog in the browser when the server had none", async () => {
  render(<CompareDashboard />);
  expect(screen.getByText(/Loading market data/)).toBeInTheDocument();
  await waitForElementToBeRemoved(() => screen.queryByText(/Loading market data/));
  expect(productsMock).toHaveBeenCalledTimes(1);
});

it("names the search and the file field, and keeps the file field reachable by keyboard (F031)", () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} />);
  expect(screen.getByRole("textbox", { name: "Search by SKU or title" })).toBeInTheDocument();
  // display:none would take it out of the tab order.
  expect(screen.getByLabelText(/^Upload Shopify CSV/)).toHaveClass("sr-only");
});

it("explains missing market prices without the backend's words (F103)", async () => {
  const cause = new Error("permission denied for table products");
  productsMock.mockRejectedValue(cause);
  render(<CompareDashboard />);
  expect(
    await screen.findByText("We couldn't load current market prices. Refresh the page to try again.")
  ).toBeInTheDocument();
  expect(screen.queryByText(/permission denied|Supabase/)).toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith("compare_market_data_failed", cause);
});
