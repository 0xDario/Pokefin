import { act, renderHook, waitFor } from "@testing-library/react";
import { fetchMarketProductsClient } from "../../../lib/clientMarketData";
import {
  compareSetsNewestFirst,
  useBoosterPackPrices,
} from "../hooks/useBoosterBoxPrices";
import { buildBoosterPackData } from "../boosterPackData";
import type { Product } from "../../ProductPrices/types";
import { showNewestProducts } from "../../../lib/newestProducts";

jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
}));

jest.mock("../../../lib/logger", () => ({
  logCaughtError: jest.fn(),
}));

const fetchProductsMock =
  fetchMarketProductsClient as jest.MockedFunction<
    typeof fetchMarketProductsClient
  >;

function makeProduct(
  id: number,
  usdPrice: number | null,
  typeName = "booster_pack"
): Product {
  return {
    id,
    usd_price: usdPrice,
    price_recorded_at: "2026-08-11T04:00:00",
    url: `https://example.com/${id}`,
    last_updated: "2026-08-11T04:00:00",
    variant: null,
    sets: {
      id,
      name: `Set ${id}`,
      code: `S${id}`,
      release_date: "2026-01-01",
    },
    product_types: {
      id: 1,
      name: typeName,
      label: typeName === "booster_pack" ? "Booster Pack" : "Booster Box",
    },
  };
}

describe("useBoosterPackPrices", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("uses guarded summary prices and lists an unpriced pack with a null price", async () => {
    // Listed rather than dropped: getPackPrice has to be able to tell a set
    // with no standard pack from one whose standard pack cannot be priced.
    fetchProductsMock.mockResolvedValue([
      makeProduct(1, 8.5),
      makeProduct(2, null),
      makeProduct(3, 150, "booster_box"),
    ]);

    const { result } = renderHook(() => useBoosterPackPrices());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.boosterPackPrices).toEqual([
      { setId: 1, setName: "Set 1", usdPrice: 8.5, variant: null },
      { setId: 2, setName: "Set 2", usdPrice: null, variant: null },
    ]);
    expect(result.current.getPackPrice(1)).toBe(8.5);
    expect(result.current.getPackPrice(2)).toBeNull();
  });

  it("does not substitute a variant when the standard pack is unpriced", async () => {
    // A recipe names only the set, so pricing ordinary packs off a variant's
    // SKU would understate or overstate the NAV without saying so.
    const standard = makeProduct(1, null);
    const variant = makeProduct(1, 4.25);
    variant.variant = "Reverse Holo";

    fetchProductsMock.mockResolvedValue([standard, variant]);

    const { result } = renderHook(() => useBoosterPackPrices());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.getPackPrice(1)).toBeNull();
  });

  it("falls back to the cheapest variant when a set has no standard pack", async () => {
    const cheap = makeProduct(1, 4.25);
    cheap.variant = "Reverse Holo";
    const dear = makeProduct(1, 9.75);
    dear.variant = "Master Ball";

    fetchProductsMock.mockResolvedValue([dear, cheap]);

    const { result } = renderHook(() => useBoosterPackPrices());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.getPackPrice(1)).toBe(4.25);
  });

  it("finishes loading with no prices when the guarded source fails", async () => {
    fetchProductsMock.mockRejectedValue(new Error("summary RPC unavailable"));

    const { result } = renderHook(() => useBoosterPackPrices());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.boosterPackPrices).toEqual([]);
    expect(result.current.error).toBe(true);
  });

  it.each([
    ["the request fails", () => fetchProductsMock.mockRejectedValueOnce(new Error("timeout"))],
    ["there is nothing in the answer", () => fetchProductsMock.mockResolvedValueOnce([])],
  ])("can be tried again when %s", async (_what, fail) => {
    fail();
    const { result } = renderHook(() => useBoosterPackPrices());
    await waitFor(() => expect(result.current.error).toBe(true));
    fetchProductsMock.mockResolvedValue([makeProduct(1, 8.5)]);
    act(() => result.current.reload());
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.sets).toHaveLength(1));
    expect(result.current.error).toBe(false);
    expect(fetchProductsMock).toHaveBeenCalledTimes(2);
  });
});

describe("compareSetsNewestFirst (F117)", () => {
  const set = (id: number, name: string, releaseDate: string) => ({
    id,
    name,
    code: `S${id}`,
    releaseDate,
  });

  it("orders newest first, undated sets last, ties by name", () => {
    const sorted = [
      set(1, "Undated B", ""),
      set(2, "Old", "2023-03-31"),
      set(3, "New", "2025-01-17"),
      set(4, "Undated A", ""),
      set(5, "Same day B", "2024-11-08"),
      set(6, "Same day A", "2024-11-08"),
    ].sort(compareSetsNewestFirst);
    expect(sorted.map((s) => s.name)).toEqual([
      "New",
      "Same day A",
      "Same day B",
      "Old",
      "Undated A",
      "Undated B",
    ]);
  });

  it("never returns NaN", () => {
    expect(Number.isNaN(compareSetsNewestFirst(set(1, "a", ""), set(2, "b", "2024-01-01")))).toBe(false);
  });
});

describe("server-supplied data (F143)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("uses it on the first render and never fetches", () => {
    const initial = buildBoosterPackData([makeProduct(1, 8.5), makeProduct(2, null)]);
    const { result } = renderHook(() => useBoosterPackPrices(initial));
    expect(result.current.loading).toBe(false);
    expect(result.current.sets.map((s) => s.id).sort()).toEqual([1, 2]);
    expect(result.current.getPackPrice(1)).toBe(8.5);
    expect(fetchProductsMock).not.toHaveBeenCalled();
  });

  it("falls back to the browser fetch when the server data is empty", async () => {
    fetchProductsMock.mockResolvedValue([makeProduct(3, 4)]);
    const { result } = renderHook(() => useBoosterPackPrices({ prices: [], sets: [], untracked: [] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchProductsMock).toHaveBeenCalledTimes(1);
    expect(result.current.getPackPrice(3)).toBe(4);
  });

  it("keeps the prices when a newer page came without any, and takes those that it has", () => {
    const priced = (usdPrice: number) => buildBoosterPackData([makeProduct(1, usdPrice)]);
    const { result, rerender } = renderHook(({ data }) => useBoosterPackPrices(data), {
      initialProps: { data: priced(8.5) as ReturnType<typeof priced> | undefined },
    });
    rerender({ data: undefined });
    expect(result.current.getPackPrice(1)).toBe(8.5);
    expect(result.current.loading).toBe(false);
    rerender({ data: priced(9) });
    expect(result.current.getPackPrice(1)).toBe(9);
    act(() => showNewestProducts([makeProduct(1, 10)]));
    expect(result.current.getPackPrice(1)).toBe(10);
    act(() => showNewestProducts(null));
    expect(fetchProductsMock).not.toHaveBeenCalled();
  });
});
