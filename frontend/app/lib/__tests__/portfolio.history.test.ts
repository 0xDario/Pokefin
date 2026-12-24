jest.mock("../supabase", () => ({ supabase: { from: jest.fn() } }));
jest.mock("../clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchNewestPricedAtClient: jest.fn(),
}));
jest.mock("../logger", () => ({ logCaughtError: jest.fn(), logSupabaseError: jest.fn() }));
jest.mock("../portfolioApi", () => {
  const actual = jest.requireActual("../portfolioApi");
  return { ...actual, fetchPortfolioHistory: jest.fn() };
});

import { supabase } from "../supabase";
import { fetchPortfolioHistory, PortfolioApiError } from "../portfolioApi";
import { getPortfolioHistory } from "../portfolio";
import type { HoldingWithProduct } from "../../components/Portfolio/types";

const fetchHistoryMock = fetchPortfolioHistory as jest.Mock;
const fromMock = supabase.from as jest.Mock;
const HOLDING = { id: 1, portfolio_id: 1, product_id: 1, quantity: 2, purchase_date: "2020-01-01" } as HoldingWithProduct;
const POINTS = [{ date: "2026-09-28", value: 20, priced_products: 1, held_products: 1 }];

beforeEach(() => jest.clearAllMocks());

it("returns [] for an empty portfolio without a request", async () => {
  expect(await getPortfolioHistory(1, 30, [])).toEqual([]);
  expect(fetchHistoryMock).not.toHaveBeenCalled();
});

it("returns the route's points and passes days and the signal through", async () => {
  fetchHistoryMock.mockResolvedValue(POINTS);
  const controller = new AbortController();
  expect(await getPortfolioHistory(1, 30, [HOLDING], controller.signal)).toEqual(POINTS);
  expect(fetchHistoryMock).toHaveBeenCalledWith(30, controller.signal);
  expect(fromMock).not.toHaveBeenCalled();
});

it("falls back to the in-browser computation on 501 (RPC not deployed)", async () => {
  fetchHistoryMock.mockRejectedValue(new PortfolioApiError("not yet", 501));
  fromMock.mockImplementation(() => {
    throw new Error("fallback reached product_price_history");
  });
  await expect(getPortfolioHistory(1, 3, [HOLDING])).rejects.toThrow(
    "fallback reached product_price_history"
  );
});

it.each([401, 500])("rethrows a %i without falling back", async (status) => {
  fetchHistoryMock.mockRejectedValue(new PortfolioApiError("x", status));
  await expect(getPortfolioHistory(1, 30, [HOLDING])).rejects.toBeInstanceOf(PortfolioApiError);
  expect(fromMock).not.toHaveBeenCalled();
});

it("rejects when the fallback's price read fails, instead of reporting no history", async () => {
  fetchHistoryMock.mockRejectedValue(new PortfolioApiError("not yet", 501));
  const query: Record<string, unknown> = {};
  for (const step of ["select", "in", "gte", "order"]) query[step] = () => query;
  query.range = () => Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
  fromMock.mockReturnValue(query);
  await expect(getPortfolioHistory(1, 3, [HOLDING])).rejects.toThrow("Failed to load price history");
});
