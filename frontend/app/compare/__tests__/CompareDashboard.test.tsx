import { fireEvent, render as baseRender, screen, waitForElementToBeRemoved } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import { fetchMarketProductsClient } from "../../lib/clientMarketData";
import { logCaughtError } from "../../lib/logger";
import { currencyWrapper } from "../../lib/testing/currency";
import { marketProduct } from "../testing/catalogue";
import { resetSellerSessionForTests } from "../sellerSession";

jest.mock("../../lib/clientMarketData", () => ({ fetchMarketProductsClient: jest.fn() }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: jest.fn() }) }));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: null, sessionStatus: "anonymous" }) }));

const productsMock = fetchMarketProductsClient as jest.Mock;
const PRODUCTS = [marketProduct(1, "DRI", "booster_box")];
const render = (ui: React.ReactElement) => baseRender(ui, { wrapper: currencyWrapper("CAD", 1.4) });

beforeEach(() => {
  jest.clearAllMocks();
  resetSellerSessionForTests();
  productsMock.mockResolvedValue(PRODUCTS);
});

it("asks for nothing when the server supplied the catalog", () => {
  render(<CompareDashboard initialMarketProducts={PRODUCTS} />);
  expect(screen.getByText(/1 USD = 1\.4000 CAD/)).toBeInTheDocument();
  expect(screen.queryByText(/Loading market data/)).toBeNull();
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

it("explains missing market prices without the backend's words, and tries again (F103)", async () => {
  const cause = new Error("permission denied for table products");
  productsMock.mockRejectedValueOnce(cause);
  render(<CompareDashboard />);
  expect(await screen.findByRole("alert")).toHaveTextContent("We could not load current market prices");
  expect(screen.queryByText(/permission denied|Supabase/)).toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith("compare_market_data_failed", cause);
  // No made-up zeros while there is nothing to compare with.
  expect(screen.getByText("Compared").parentElement).toHaveTextContent("\u2014");

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitForElementToBeRemoved(() => screen.queryByText(/Loading market data/));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(productsMock).toHaveBeenCalledTimes(2);
});

it("takes an empty catalogue for a failure", async () => {
  productsMock.mockResolvedValue([]);
  render(<CompareDashboard />);
  expect(await screen.findByRole("alert")).toHaveTextContent("We could not load current market prices");
});
