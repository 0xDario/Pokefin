import { act, renderHook } from "@testing-library/react";
import type { ProductSearchResult } from "../types";

jest.mock("../../../lib/portfolio", () => ({ searchProducts: jest.fn(), loadPrices: jest.fn() }));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));
import { logCaughtError } from "../../../lib/logger";
import { loadPrices, searchProducts } from "../../../lib/portfolio";
import { ScriptNotLoadedError } from "../../../lib/scriptNotLoaded";
import { useProductSearch } from "../hooks/useProductSearch";

const searchMock = searchProducts as jest.Mock;
const P1 = { id: 1 } as ProductSearchResult;
const P2 = { id: 2 } as ProductSearchResult;
let answers: Record<string, (answer: { products: ProductSearchResult[]; total: number }) => void>;

beforeEach(() => {
  jest.useFakeTimers();
  answers = {};
  searchMock.mockReset();
  searchMock.mockImplementation((query: string) => new Promise((resolve) => { answers[query] = resolve; }));
});
afterEach(() => jest.useRealTimers());

function setup() {
  const { result } = renderHook(() => useProductSearch());
  const type = (query: string, ms = 300) => {
    act(() => result.current.setSearchQuery(query));
    act(() => jest.advanceTimersByTime(ms));
  };
  const answer = (query: string, r: ProductSearchResult[]) => act(async () => answers[query]({ products: r, total: r.length }));
  return { result, type, answer };
}

it("ignores an earlier search that answers last", async () => {
  const { result, type, answer } = setup();
  type("pika");
  type("pikachu");
  await answer("pikachu", [P2]);
  await answer("pika", [P1]);
  expect(result.current.results).toEqual([P2]);
  expect(result.current.loading).toBe(false);
});

it("keeps the spinner until the current search answers", async () => {
  const { result, type, answer } = setup();
  type("pika");
  type("pikachu");
  await answer("pika", [P1]);
  expect(result.current.loading).toBe(true);
  expect(result.current.results).toEqual([]);
});

it("stops loading when the query is shortened mid-flight", async () => {
  const { result, type, answer } = setup();
  type("pika");
  type("p");
  await answer("pika", [P1]);
  expect(result.current).toMatchObject({ loading: false, results: [], error: null });
});

it("never searches for fewer than two characters, and debounces the rest", () => {
  const { result, type } = setup();
  type("p");
  expect(searchMock).not.toHaveBeenCalled();
  expect(result.current.loading).toBe(false);
  type("pi", 100);
  type("pik", 100);
  type("pika");
  expect(searchMock.mock.calls).toEqual([["pika"]]);
});

it("reports a failed search in fixed words and logs the original", async () => {
  const cause = new TypeError("Failed to fetch");
  searchMock.mockRejectedValue(cause);
  const { result, type } = setup();
  type("pika");
  await act(async () => {});
  expect(result.current).toMatchObject({
    loading: false,
    results: [],
    error: "Search failed. Please try again.",
  });
  expect(logCaughtError).toHaveBeenCalledWith("product_search_failed", cause);

  // Typing the same text would not search again; retry does.
  searchMock.mockResolvedValue({ products: [P1], total: 7 });
  act(() => result.current.retry());
  expect(result.current).toMatchObject({ loading: true, error: null });
  await act(async () => jest.advanceTimersByTime(300));
  expect(result.current).toMatchObject({ loading: false, results: [P1], total: 7, error: null });
});

it("asks for a reload when the search itself is gone, until another text is searched", async () => {
  searchMock.mockRejectedValue(new ScriptNotLoadedError(new Error("ChunkLoadError"), true));
  const { result, type } = setup();
  type("pika");
  await act(async () => {});
  expect(result.current.reloadNeeded).toBe(true);
  expect(result.current.error).toMatch(/Reload the page/);
  type("pikachu");
  expect(result.current).toMatchObject({ loading: true, error: null, reloadNeeded: false });
});

it("fills in prices that arrive after the names", async () => {
  const waiting = { ...P1, usd_price: null, price_unavailable: true };
  const priced = { ...P1, usd_price: 5, price_unavailable: false };
  (loadPrices as jest.Mock).mockResolvedValue([priced]);
  const { result, type, answer } = setup();
  type("pika");
  await answer("pika", [waiting]);
  expect(result.current.results).toEqual([waiting]);
  await act(async () => jest.advanceTimersByTimeAsync(2_000));
  expect(result.current).toMatchObject({ results: [priced], total: 1, loading: false });
});
