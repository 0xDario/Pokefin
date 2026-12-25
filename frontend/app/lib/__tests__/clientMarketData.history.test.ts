import type { ChartTimeframe } from "../../components/ProductPrices/types";
import { getReturnPercent, rangePoints, toDailyPoints } from "../marketMath";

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
  expect(inCalls.map((chunk) => chunk.length)).toEqual([9, 9, 7]);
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
    ...Array(9).fill("rejected"),
    ...Array(3).fill("fulfilled"),
  ]);
  expect(fromMock).toHaveBeenCalledTimes(2);

  mockHistoryQuery((ids) => ({ data: rowsFor(ids), error: null }));
  const retry = fetchProductHistoryClient(1, "3M");
  await jest.advanceTimersByTimeAsync(100);
  await expect(retry).resolves.toHaveLength(3);
  expect(fromMock).toHaveBeenCalledTimes(3);
});

describe("a hole in the prices where the range starts", () => {
  const dayBefore = (days: number) =>
    new Date(Date.UTC(2026, 11, 25 - days)).toISOString().slice(0, 10);

  /** Answers like the database: the rows from the asked day on, 1000 a page. */
  function mockTable(rows: Row[]) {
    fromMock.mockImplementation(() => {
      let found = rows;
      const builder = {
        select: () => builder,
        in: (_column: string, ids: number[]) => {
          inCalls.push(ids);
          found = found.filter((row) => ids.includes(row.product_id));
          return builder;
        },
        gte: (_column: string, day: string) => {
          found = found.filter((row) => row.recorded_at >= day);
          return builder;
        },
        order: () => builder,
        range: (from: number, to: number) => {
          rangeCalls.push([from, to]);
          return Promise.resolve({ data: found.slice(from, to + 1), error: null });
        },
      };
      return builder;
    });
  }

  // Early and late in the UTC day, when a visitor's own date is another one.
  const instants = ["2026-12-25T00:30:00Z", "2026-12-25T12:00:00Z", "2026-12-25T23:30:00Z"];
  const ranges: [ChartTimeframe, number, number][] = [
    ["7D", 7, 7],
    ["1M", 30, 7],
    ["3M", 90, 14],
    ["6M", 180, 14],
    ["1Y", 365, 14],
  ];

  it.each(ranges)("%s opened directly starts at the price its return starts from", async (range, days, reach) => {
    for (const instant of instants) {
      jest.resetModules();
      jest.setSystemTime(new Date(instant));
      const { fetchProductHistoryClient } = await import("../clientMarketData");
      // 100 at the oldest day a return may start from, then 80 rising to 90.
      mockTable(
        [
          [days + reach + 1, 500],
          [days + reach, 100],
          [days - 5, 80],
          [0, 90],
        ].map(([ago, usd]) => ({ product_id: 53, usd_price: usd, recorded_at: `${dayBefore(ago)}T04:00:00` }))
      );
      const pending = fetchProductHistoryClient(53, range);
      await jest.advanceTimersByTimeAsync(100);
      const history = await pending;

      const now = new Date();
      expect(getReturnPercent(history, days, now)).toBeCloseTo(-10, 6);
      const { points, fromStart } = rangePoints(toDailyPoints(history), days, now);
      expect(fromStart).toBe(true);
      expect(points.map((point) => point.price)).toEqual([100, 80, 90]);
    }
  });

  it.each(ranges)("a full batch at %s still fits in one page", async (range) => {
    jest.setSystemTime(new Date(instants[0]));
    const { fetchProductHistoryClient } = await import("../clientMarketData");
    const ids = Array.from({ length: 70 }, (_, index) => index + 1);
    mockTable(
      ids.flatMap((id) =>
        Array.from({ length: 400 }, (_, ago) => ({
          product_id: id,
          usd_price: 1,
          recorded_at: `${dayBefore(ago)}T04:00:00`,
        }))
      )
    );
    const pending = ids.map((id) => fetchProductHistoryClient(id, range));
    await jest.advanceTimersByTimeAsync(100);
    await Promise.all(pending);
    expect(inCalls.length).toBeGreaterThan(1);
    expect(rangeCalls.every(([from]) => from === 0)).toBe(true);
  });
});
