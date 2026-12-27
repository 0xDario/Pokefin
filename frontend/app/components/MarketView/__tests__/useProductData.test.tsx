/**
 * Regression tests for the Market View infinite re-render / refetch loop.
 *
 * Lives under MarketView/__tests__ because that is the directory this change
 * owns; the hook under test is ProductPrices/hooks/useProductData and is the
 * data source for MarketView, ProductPrices and RecentlyReleased.
 */
import { act, renderHook, waitFor } from "@testing-library/react";

jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchProductHistoryClient: jest.fn(),
}));

import {
  fetchMarketProductsClient,
  fetchProductHistoryClient,
} from "../../../lib/clientMarketData";
import { useProductData } from "../../ProductPrices/hooks/useProductData";
import { showNewestProducts } from "../../../lib/newestProducts";
import type { ChartTimeframe, PriceHistoryEntry, Product } from "../../ProductPrices/types";

const fetchHistoryMock = fetchProductHistoryClient as jest.MockedFunction<
  typeof fetchProductHistoryClient
>;
const fetchProductsMock = fetchMarketProductsClient as jest.MockedFunction<
  typeof fetchMarketProductsClient
>;

// id 442 (XY Yveltal ETB) is one of the four live products with zero rows in
// product_price_history; expanding it used to pin the main thread.
const EMPTY_HISTORY_PRODUCT_ID = 442;

function makeProduct(id: number): Product {
  return {
    id,
    usd_price: 100,
    url: "https://example.test/product",
    last_updated: "2026-07-01T00:00:00",
    sets: { name: "Test Set", code: "TST", release_date: "2026-01-01" },
    product_types: { id: 1, name: "elite_trainer_box", label: "Elite Trainer Box" },
  };
}

function makeHistory(count: number): PriceHistoryEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    usd_price: 100 + index,
    recorded_at: `2026-06-${String(index + 1).padStart(2, "0")}T00:00:00`,
  }));
}

const PRODUCTS = [makeProduct(EMPTY_HISTORY_PRODUCT_ID), makeProduct(475)];

beforeEach(() => {
  jest.clearAllMocks();
  fetchProductsMock.mockResolvedValue([]);
  fetchHistoryMock.mockResolvedValue([]);
});

describe("useProductData - ensureHistoryLoaded stability", () => {
  it("keeps a single identity across rerenders and across state updates", async () => {
    fetchHistoryMock.mockResolvedValue(makeHistory(3));

    const { result, rerender } = renderHook(
      (props: { initialProducts: Product[] }) => useProductData(props),
      { initialProps: { initialProducts: PRODUCTS } }
    );

    const first = result.current.ensureHistoryLoaded;

    rerender({ initialProducts: PRODUCTS });
    expect(result.current.ensureHistoryLoaded).toBe(first);

    // A fetch flips the loading store and priceHistory; the callback identity
    // must survive both of those state updates, otherwise every consumer
    // effect that lists it as a dependency re-fires and refetches forever.
    await act(async () => {
      await result.current.ensureHistoryLoaded(475, "1Y");
    });

    expect(result.current.priceHistory[475]).toHaveLength(3);
    expect(result.current.ensureHistoryLoaded).toBe(first);

    // A brand new (but content-identical) initialProducts array — what an
    // inline `= []` prop default or a parent `.filter()` produces every render
    // — must not change the identity either.
    rerender({ initialProducts: [...PRODUCTS] });
    expect(result.current.ensureHistoryLoaded).toBe(first);
  });

  it("does not refetch a product whose history is legitimately empty", async () => {
    fetchHistoryMock.mockResolvedValue([]);

    const { result } = renderHook(() =>
      useProductData({ initialProducts: PRODUCTS })
    );

    await act(async () => {
      await result.current.ensureHistoryLoaded(EMPTY_HISTORY_PRODUCT_ID, "1Y");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(1);

    // The old guard required history.length > 0, so this second call (and
    // every subsequent effect re-fire) issued another network request.
    let second: PriceHistoryEntry[] = [];
    await act(async () => {
      second = await result.current.ensureHistoryLoaded(
        EMPTY_HISTORY_PRODUCT_ID,
        "1Y"
      );
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(1);
    expect(second).toEqual([]);

    await act(async () => {
      await result.current.ensureHistoryLoaded(EMPTY_HISTORY_PRODUCT_ID, "7D");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(1);
  });

  it("still refetches when a wider timeframe is requested, then caches it", async () => {
    fetchHistoryMock.mockImplementation(async (_productId, timeframe) =>
      makeHistory(timeframe === "1Y" ? 10 : 2)
    );

    const { result } = renderHook(() =>
      useProductData({ initialProducts: PRODUCTS })
    );

    await act(async () => {
      await result.current.ensureHistoryLoaded(475, "1M");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(1);
    expect(result.current.priceHistory[475]).toHaveLength(2);
    expect(result.current.historyDays[475]).toBe(30);

    // Wider range -> must refetch.
    await act(async () => {
      await result.current.ensureHistoryLoaded(475, "1Y");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(2);
    expect(result.current.priceHistory[475]).toHaveLength(10);
    expect(result.current.historyDays[475]).toBe(365);

    // Narrower range afterwards -> served from the widened cache.
    await act(async () => {
      await result.current.ensureHistoryLoaded(475, "1M");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(2);
    expect(result.current.priceHistory[475]).toHaveLength(10);
  });

  it("collapses concurrent calls for the same product and range", async () => {
    const { result } = renderHook(() =>
      useProductData({ initialProducts: PRODUCTS })
    );

    await act(async () => {
      await Promise.all([
        result.current.ensureHistoryLoaded(EMPTY_HISTORY_PRODUCT_ID, "1Y"),
        result.current.ensureHistoryLoaded(EMPTY_HISTORY_PRODUCT_ID, "1Y"),
        result.current.ensureHistoryLoaded(EMPTY_HISTORY_PRODUCT_ID, "1Y"),
      ]);
    });

    expect(fetchHistoryMock).toHaveBeenCalledTimes(1);
    expect(result.current.historyLoadingStore.getLoadingIds()).toEqual([]);
  });

  it("clears the loading flag and returns [] when the fetch fails", async () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    fetchHistoryMock.mockRejectedValue(new Error("network down"));

    const { result } = renderHook(() =>
      useProductData({ initialProducts: PRODUCTS })
    );

    let history: PriceHistoryEntry[] = [{ usd_price: 1, recorded_at: "x" }];
    await act(async () => {
      history = await result.current.ensureHistoryLoaded(475, "1Y");
    });

    expect(history).toEqual([]);
    expect(result.current.historyLoadingStore.getLoadingIds()).toEqual([]);
    // A failed fetch must NOT be recorded as loaded, so a retry is possible.
    await act(async () => {
      await result.current.ensureHistoryLoaded(475, "1Y");
    });
    expect(fetchHistoryMock).toHaveBeenCalledTimes(2);

    consoleError.mockRestore();
  });
});

describe("useProductData - loading flags stay out of React state", () => {
  it("does not re-render the host when a load starts, only when history arrives", async () => {
    let resolveFetch!: (history: PriceHistoryEntry[]) => void;
    fetchHistoryMock.mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve; })
    );

    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useProductData({ initialProducts: PRODUCTS });
    });
    const before = renders;

    let pending!: Promise<PriceHistoryEntry[]>;
    act(() => {
      pending = result.current.ensureHistoryLoaded(475, "3M");
    });
    expect(renders).toBe(before);
    expect(result.current.historyLoadingStore.isLoading(475)).toBe(true);

    await act(async () => {
      resolveFetch(makeHistory(3));
      await pending;
    });
    expect(renders).toBe(before + 1);
    expect(result.current.priceHistory[475]).toHaveLength(3);
    expect(result.current.historyLoadingStore.isLoading(475)).toBe(false);
  });

  it("stays loading while a wider range is still in flight", async () => {
    const resolvers: Partial<Record<ChartTimeframe, (history: PriceHistoryEntry[]) => void>> = {};
    fetchHistoryMock.mockImplementation(
      (_productId, timeframe) =>
        new Promise((resolve) => {
          resolvers[timeframe] = resolve;
        })
    );

    const { result } = renderHook(() => useProductData({ initialProducts: PRODUCTS }));

    let narrow!: Promise<PriceHistoryEntry[]>;
    let wide!: Promise<PriceHistoryEntry[]>;
    act(() => {
      narrow = result.current.ensureHistoryLoaded(475, "3M");
      wide = result.current.ensureHistoryLoaded(475, "1Y");
    });

    await act(async () => {
      resolvers["3M"]!(makeHistory(2));
      await narrow;
    });
    expect(result.current.historyLoadingStore.isLoading(475)).toBe(true);

    await act(async () => {
      resolvers["1Y"]!(makeHistory(10));
      await wide;
    });
    expect(result.current.historyLoadingStore.isLoading(475)).toBe(false);
    expect(result.current.priceHistory[475]).toHaveLength(10);
  });
});

describe("useProductData - two ranges on their way at once", () => {
  const ID = 475;
  let answer: Partial<
    Record<ChartTimeframe, { resolve: (rows: PriceHistoryEntry[]) => void; reject: (error: Error) => void }>
  >;
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    answer = {};
    consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    fetchHistoryMock.mockImplementation(
      (_productId, timeframe) =>
        new Promise((resolve, reject) => {
          answer[timeframe] = { resolve, reject };
        })
    );
  });
  afterEach(() => consoleError.mockRestore());

  function start() {
    const { result } = renderHook(() => useProductData({ initialProducts: PRODUCTS }));
    const store = result.current.historyLoadingStore;
    return {
      pick: (timeframe: ChartTimeframe) =>
        act(() => void result.current.ensureHistoryLoaded(ID, timeframe)),
      load: (timeframe: ChartTimeframe, rows: number) =>
        act(async () => answer[timeframe]!.resolve(makeHistory(rows))),
      fail: (timeframe: ChartTimeframe) =>
        act(async () => answer[timeframe]!.reject(new Error("cancelled"))),
      state: () => ({
        failed: store.hasFailed(ID),
        loading: store.isLoading(ID),
        rows: result.current.priceHistory[ID]?.length,
      }),
    };
  }

  it("keeps the picked range when the one before it fails late", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    pick("1Y");
    await load("1Y", 30);
    expect(state()).toEqual({ failed: false, loading: true, rows: 30 });
    await fail("3M");
    expect(state()).toEqual({ failed: false, loading: false, rows: 30 });
  });

  it("does not call the picked range failed while it is still on its way", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    pick("1Y");
    await fail("3M");
    expect(state()).toEqual({ failed: false, loading: true, rows: undefined });
    await load("1Y", 30);
    expect(state()).toEqual({ failed: false, loading: false, rows: 30 });
  });

  it("still says that the picked range failed when a shorter one lands later", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    pick("1Y");
    await fail("1Y");
    await load("3M", 9);
    expect(state()).toEqual({ failed: true, loading: false, rows: 9 });

    // Back to the range that is here.
    pick("3M");
    expect(state()).toEqual({ failed: false, loading: false, rows: 9 });
  });

  it("keeps a loaded range when a longer one, no longer picked, fails", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    await load("3M", 9);
    pick("1Y");
    pick("3M");
    await fail("1Y");
    expect(state()).toEqual({ failed: false, loading: false, rows: 9 });
  });

  it("shows a retry at once, also while another range is on its way", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    pick("1Y");
    await fail("1Y");
    expect(state()).toEqual({ failed: true, loading: true, rows: undefined });
    pick("1Y");
    expect(state()).toEqual({ failed: false, loading: true, rows: undefined });
    await load("3M", 9);
    await fail("1Y");
    expect(state()).toEqual({ failed: true, loading: false, rows: 9 });
  });

  it("forgets the failure when the visitor goes back to a range that is on its way", async () => {
    const { pick, load, fail, state } = start();
    pick("3M");
    pick("1Y");
    await fail("1Y");
    pick("3M");
    expect(state()).toEqual({ failed: false, loading: true, rows: undefined });
    await load("3M", 9);
    expect(state()).toEqual({ failed: false, loading: false, rows: 9 });
  });
});

describe("useProductData - products effect", () => {
  it("fetches products only once when initialProducts is an unstable empty array", async () => {
    const { rerender } = renderHook(
      (props: { initialProducts: Product[] }) => useProductData(props),
      { initialProps: { initialProducts: [] as Product[] } }
    );

    await act(async () => {
      rerender({ initialProducts: [] });
      rerender({ initialProducts: [] });
      rerender({ initialProducts: [] });
    });

    expect(fetchProductsMock).toHaveBeenCalledTimes(1);
  });
});

describe("useProductData - newer products in a page that stayed open", () => {
  const setup = () =>
    renderHook((props: { initialProducts: Product[] }) => useProductData(props), {
      initialProps: { initialProducts: PRODUCTS },
    });
  const newer = () => PRODUCTS.map((product) => ({ ...product, usd_price: 142 }));

  it("loads a history again, and shows the old one until then without a sign of loading", async () => {
    fetchHistoryMock.mockResolvedValue(makeHistory(3));
    const { result, rerender } = setup();
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    const before = result.current.ensureHistoryLoaded;

    rerender({ initialProducts: newer() });
    expect(result.current.products[0].usd_price).toBe(142);
    expect(result.current.priceHistory[475]).toHaveLength(3);
    // The effects of the cards on screen depend on it, and ask again.
    expect(result.current.ensureHistoryLoaded).not.toBe(before);

    let answer!: (history: PriceHistoryEntry[]) => void;
    fetchHistoryMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let request!: Promise<unknown>;
    act(() => { request = result.current.ensureHistoryLoaded(475, "1Y"); });
    expect(result.current.historyLoadingStore.isLoading(475)).toBe(false);
    expect(result.current.priceHistory[475]).toHaveLength(3);
    await act(async () => { answer(makeHistory(4)); await request; });
    expect(result.current.priceHistory[475]).toHaveLength(4);
    expect(result.current.historyDays[475]).toBe(365);

    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    expect(fetchHistoryMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the chart when that fails, says nothing, and tries again", async () => {
    fetchHistoryMock.mockResolvedValue(makeHistory(3));
    const { result, rerender } = setup();
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    rerender({ initialProducts: newer() });
    fetchHistoryMock.mockRejectedValueOnce(new Error("offline"));
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    expect(result.current.priceHistory[475]).toHaveLength(3);
    expect(result.current.historyLoadingStore.hasFailed(475)).toBe(false);
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    expect(fetchHistoryMock).toHaveBeenCalledTimes(3);
  });

  it("keeps the products when the newer page came without any", () => {
    const { result, rerender } = setup();
    rerender({ initialProducts: [] });
    expect(result.current.products).toEqual(PRODUCTS);
    expect(result.current.loading).toBe(false);
    expect(fetchProductsMock).not.toHaveBeenCalled();
  });

  it("does not go back to an older history that arrives late, also of a wider range", async () => {
    const { result, rerender } = setup();
    let answer!: (history: PriceHistoryEntry[]) => void;
    fetchHistoryMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    let old!: Promise<unknown>;
    act(() => { old = result.current.ensureHistoryLoaded(475, "1Y"); });
    rerender({ initialProducts: newer() });
    fetchHistoryMock.mockResolvedValue(makeHistory(4));
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "3M")));
    await act(async () => { answer(makeHistory(9)); await old; });
    expect(result.current.priceHistory[475]).toHaveLength(4);
    expect(result.current.historyDays[475]).toBe(90);
    // The year is still to be loaded.
    await act(async () => void (await result.current.ensureHistoryLoaded(475, "1Y")));
    expect(fetchHistoryMock).toHaveBeenCalledTimes(3);
    expect(result.current.historyDays[475]).toBe(365);
  });

  it("takes newer prices also for products that the browser had to load itself", async () => {
    fetchProductsMock.mockResolvedValue(PRODUCTS);
    const { result } = renderHook(() => useProductData({ initialProducts: [] }));
    await waitFor(() => expect(result.current.products).toHaveLength(PRODUCTS.length));
    const before = result.current.ensureHistoryLoaded;
    act(() => showNewestProducts(newer()));
    expect(result.current.products[0].usd_price).toBe(142);
    expect(result.current.ensureHistoryLoaded).not.toBe(before);
    act(() => showNewestProducts(null));
    expect(fetchProductsMock).toHaveBeenCalledTimes(1);
  });
});
