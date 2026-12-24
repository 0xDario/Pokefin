/**
 * WP12 (review F011): the modules that read public data do not load the
 * browser Supabase client until they query, and a failed load degrades the
 * same way a failed query does.
 */
import { DEFAULT_EXCHANGE_RATE } from "../marketData";

const mockRpc = jest.fn();
const mockFrom = jest.fn();
let mockEvaluations = 0;
let mockFailLoad = false;

jest.mock("../supabase", () => {
  mockEvaluations += 1;
  if (mockFailLoad) {
    throw new Error("ChunkLoadError: Loading chunk failed");
  }
  return {
    supabase: {
      rpc: (...args: unknown[]) => mockRpc(...args),
      from: (...args: unknown[]) => mockFrom(...args),
    },
  };
});

jest.mock("../logger", () => ({
  logCaughtError: jest.fn(),
  logSupabaseError: jest.fn(),
}));

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  mockEvaluations = 0;
  mockFailLoad = false;
});

afterEach(() => {
  jest.useRealTimers();
});

it.each([
  "../clientMarketData",
  "../exchangeRate",
  "../portfolio",
  "../../components/BoxCalculator/sharedRecipe",
])("importing %s does not load the client", async (modulePath) => {
  await import(modulePath);
  expect(mockEvaluations).toBe(0);
});

it("loads the client on the first query, once", async () => {
  const single = jest.fn().mockResolvedValue({
    data: { usd_to_cad: 1.4, recorded_at: "2026-09-01T00:00:00" },
    error: null,
  });
  mockFrom.mockReturnValue({
    select: () => ({ order: () => ({ limit: () => ({ single }) }) }),
  });
  mockRpc.mockResolvedValue({ data: [], error: null });

  const { fetchLatestExchangeRateClient } = await import("../exchangeRate");
  expect(mockEvaluations).toBe(0);
  await expect(fetchLatestExchangeRateClient()).resolves.toMatchObject({ rate: 1.4 });
  expect(mockEvaluations).toBe(1);

  const { fetchVolumeMetrics } = await import("../clientMarketData");
  await fetchVolumeMetrics();
  expect(mockRpc).toHaveBeenCalledWith("get_market_product_volume_metrics");
  expect(mockEvaluations).toBe(1);
});

describe("a failed load degrades exactly like a failed query", () => {
  beforeEach(() => {
    mockFailLoad = true;
  });

  it("never-throw readers return their fallback", async () => {
    const { fetchLatestExchangeRateClient } = await import("../exchangeRate");
    const {
      fetchVolumeMetrics,
      fetchSalesHistory,
      fetchNewestPricedAtClient,
    } = await import("../clientMarketData");
    const { fetchSharedRecipe } = await import(
      "../../components/BoxCalculator/sharedRecipe"
    );

    await expect(fetchLatestExchangeRateClient()).resolves.toEqual({
      rate: DEFAULT_EXCHANGE_RATE,
      date: null,
    });
    await expect(fetchVolumeMetrics()).resolves.toEqual({});
    await expect(fetchSalesHistory(1, 30)).resolves.toEqual([]);
    const newest = await fetchNewestPricedAtClient([1]);
    expect(newest.size).toBe(0);
    await expect(
      fetchSharedRecipe("0123456789abcdef0123456789abcdef")
    ).resolves.toBeNull();

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("the product search and the import catalog reject: an empty list would read as an answer", async () => {
    const { getAllProducts, searchProducts } = await import("../portfolio");
    await expect(getAllProducts()).rejects.toThrow(/ChunkLoadError/);
    await expect(searchProducts("ev")).rejects.toThrow(/ChunkLoadError/);
  });

  it("fetchMarketProductsClient rejects, as it does on a query error", async () => {
    const { fetchMarketProductsClient } = await import("../clientMarketData");
    await expect(fetchMarketProductsClient()).rejects.toThrow(/ChunkLoadError/);
  });

  it("a queued price-history request is rejected, not left pending", async () => {
    jest.useFakeTimers();
    const { fetchProductHistoryClient } = await import("../clientMarketData");
    const pending = fetchProductHistoryClient(1, "3M");
    const settled = expect(pending).rejects.toThrow(/ChunkLoadError/);
    await jest.advanceTimersByTimeAsync(100);
    await settled;
    expect(mockFrom).not.toHaveBeenCalled();
  });
});
