export {};

const fromMock = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    rpc: jest.fn(),
    from: (...args: unknown[]) => fromMock(...args),
  },
}));

jest.mock("../logger", () => ({
  logSupabaseError: jest.fn(),
  logCaughtError: jest.fn(),
}));

type Row = { product_id: number; usd_price: number; recorded_at: string };

let inCalls: number[][];
let rangeCalls: Array<[number, number]>;

function rowsFor(ids: number[], perProduct = 3): Row[] {
  return ids.flatMap((id) =>
    Array.from({ length: perProduct }, (_, day) => ({
      product_id: id,
      usd_price: id * 100 + day,
      recorded_at: `2026-09-${String(day + 1).padStart(2, "0")}T04:00:00`,
    }))
  );
}

function mockHistoryQuery(
  respond: (ids: number[], from: number) => { data: Row[] | null; error: unknown }
) {
  fromMock.mockImplementation(() => {
    let ids: number[] = [];
    const builder = {
      select: () => builder,
      in: (_column: string, values: number[]) => {
        ids = values;
        inCalls.push(values);
        return builder;
      },
      gte: () => builder,
      order: () => builder,
      range: (from: number, to: number) => {
        rangeCalls.push([from, to]);
        return Promise.resolve(respond(ids, from));
      },
    };
    return builder;
  });
}

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  jest.useFakeTimers();
  inCalls = [];
  rangeCalls = [];
});

afterEach(() => {
  jest.useRealTimers();
});

it("answers 25 cards at 3M with three chunked queries", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));

  const ids = Array.from({ length: 25 }, (_, index) => index + 1);
  const pending = ids.map((id) => fetchProductHistoryClient(id, "3M"));
  expect(fromMock).not.toHaveBeenCalled(); // still inside the window

  await jest.advanceTimersByTimeAsync(100);
  const results = await Promise.all(pending);

  expect(fromMock).toHaveBeenCalledTimes(3);
  expect(inCalls.map((chunk) => chunk.length)).toEqual([10, 10, 5]);
  results.forEach((history, index) => {
    expect(history).toHaveLength(3);
    expect(history.every((entry) => Math.floor(entry.usd_price / 100) === ids[index])).toBe(true);
  });
});

it("chunks a 1Y timeframe by two so a chunk fits one 1000-row page", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));

  const pending = [1, 2, 3, 4, 5].map((id) => fetchProductHistoryClient(id, "1Y"));
  await jest.advanceTimersByTimeAsync(100);
  await Promise.all(pending);

  expect(inCalls).toEqual([[1, 2], [3, 4], [5]]);
});

it("queries each timeframe requested in one window separately", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));

  const pending = [
    fetchProductHistoryClient(1, "3M"),
    fetchProductHistoryClient(2, "3M"),
    fetchProductHistoryClient(1, "1Y"),
  ];
  await jest.advanceTimersByTimeAsync(100);
  await Promise.all(pending);

  expect(inCalls).toEqual([[1, 2], [1]]);
});

it("starts a new query for a request made after the window closed", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));

  const first = fetchProductHistoryClient(1, "3M");
  await jest.advanceTimersByTimeAsync(100);
  await first;
  const second = fetchProductHistoryClient(2, "3M");
  await jest.advanceTimersByTimeAsync(100);
  await second;

  expect(inCalls).toEqual([[1], [2]]);
});

it("dedupes a repeated request, then answers narrower ranges from the cache", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));

  const first = fetchProductHistoryClient(1, "3M");
  expect(fetchProductHistoryClient(1, "3M")).toBe(first);
  await jest.advanceTimersByTimeAsync(100);
  const history = await first;
  expect(inCalls).toEqual([[1]]);

  // No timer advance: only a cache hit can resolve this.
  await expect(fetchProductHistoryClient(1, "1M")).resolves.toBe(history);
  expect(fromMock).toHaveBeenCalledTimes(1);
});

it("caches a product with no rows as an empty history", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery(() => ({ data: rowsFor([2]), error: null }));

  const pending = [1, 2].map((id) => fetchProductHistoryClient(id, "3M"));
  await jest.advanceTimersByTimeAsync(100);
  const [empty, filled] = await Promise.all(pending);
  expect(empty).toEqual([]);
  expect(filled).toHaveLength(3);

  await expect(fetchProductHistoryClient(1, "3M")).resolves.toEqual([]);
  expect(fromMock).toHaveBeenCalledTimes(1);
});

it("reads the next page when a chunk fills one", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((_ids, from) => ({
    data: rowsFor([1], from === 0 ? 1000 : 5),
    error: null,
  }));

  const pending = fetchProductHistoryClient(1, "7D");
  await jest.advanceTimersByTimeAsync(100);

  await expect(pending).resolves.toHaveLength(1005);
  expect(rangeCalls).toEqual([
    [0, 999],
    [1000, 1999],
  ]);
});

it("fails only the products in the failed chunk, and a retry queries again", async () => {
  const { fetchProductHistoryClient } = await import("../clientMarketData");
  mockHistoryQuery((ids) =>
    ids.includes(1)
      ? { data: null, error: { message: "boom" } }
      : { data: rowsFor(ids), error: null }
  );

  const pending = Promise.allSettled(
    Array.from({ length: 12 }, (_, index) => fetchProductHistoryClient(index + 1, "3M"))
  );
  await jest.advanceTimersByTimeAsync(100);
  const statuses = (await pending).map((result) => result.status);
  expect(statuses).toEqual([
    ...Array(10).fill("rejected"),
    ...Array(2).fill("fulfilled"),
  ]);
  expect(fromMock).toHaveBeenCalledTimes(2);

  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));
  const retry = fetchProductHistoryClient(1, "3M");
  await jest.advanceTimersByTimeAsync(100);
  await expect(retry).resolves.toHaveLength(3);
  expect(fromMock).toHaveBeenCalledTimes(3);
});
