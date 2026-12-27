export {};

const fromMock = jest.fn();
jest.mock("../supabase", () => ({ supabase: { from: fromMock } }));
jest.mock("../logger", () => ({ logCaughtError: jest.fn() }));

type Result = { data: unknown; error: unknown };
const DOWN: Result = { data: null, error: { message: "down" } };
const row = (usd_to_cad: unknown, recorded_at = "2026-09-25T00:00:00"): Result => ({
  data: { usd_to_cad, recorded_at },
  error: null,
});

/** Answer the next queries with these results, in order. */
function answer(...results: Result[]) {
  for (const result of results) {
    fromMock.mockImplementationOnce(() => ({
      select: () => ({ order: () => ({ limit: () => ({ single: async () => result }) }) }),
    }));
  }
}

let now = 0;

async function load() {
  return import("../exchangeRate");
}

beforeEach(() => {
  jest.resetModules();
  fromMock.mockReset();
  now = Date.parse("2026-09-25T12:00:00Z");
  jest.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => jest.restoreAllMocks());

it("makes one query for two calls inside the time limit", async () => {
  const { fetchLatestExchangeRateClient: rate } = await load();
  answer(row(1.41));
  expect(await rate()).toEqual({ rate: 1.41, date: "2026-09-25" });
  expect(await rate()).toEqual({ rate: 1.41, date: "2026-09-25" });
  expect(fromMock).toHaveBeenCalledTimes(1);
});

it("asks again after the time limit", async () => {
  const { fetchLatestExchangeRateClient: rate, EXCHANGE_RATE_TTL_MS } = await load();
  answer(row(1.41), row(1.42, "2026-09-28T00:00:00"));
  await rate();
  now += EXCHANGE_RATE_TTL_MS;
  expect(await rate()).toEqual({ rate: 1.42, date: "2026-09-28" });
});

it.each([
  ["a failed query", DOWN],
  ["a row without a rate", row(null)],
  ["a rate of zero", row(0)],
  ["a rate without a date", { data: { usd_to_cad: 1.4, recorded_at: null }, error: null }],
])("knows no rate after %s, and asks again", async (_label, bad) => {
  const { fetchLatestExchangeRateClient: rate } = await load();
  answer(bad, row(1.41));
  expect(await rate()).toBeNull();
  expect((await rate())?.rate).toBe(1.41);
});

it("does not pass an expired rate off as a new one when a refresh fails, and asks again", async () => {
  const { fetchLatestExchangeRateClient: rate, EXCHANGE_RATE_TTL_MS } = await load();
  answer(row(1.41), DOWN, row(1.42));
  await rate();
  now += EXCHANGE_RATE_TTL_MS;
  expect(await rate()).toBeNull();
  expect((await rate())?.rate).toBe(1.42);
});

it("shares one query between concurrent calls, and remembers its answer", async () => {
  const { fetchLatestExchangeRateClient: rate } = await load();
  answer(row(1.41));
  const [a, b] = await Promise.all([rate(), rate()]);
  expect(a).toBe(b);
  await rate();
  expect(fromMock).toHaveBeenCalledTimes(1);
});

it("reports an old rate once, and still uses it", async () => {
  const { fetchLatestExchangeRateClient: rate, EXCHANGE_RATE_TTL_MS } = await load();
  const { logCaughtError } = await import("../logger");
  (logCaughtError as jest.Mock).mockClear();
  answer(row(1.41, "2020-01-01T00:00:00"), row(1.41, "2020-01-01T00:00:00"));
  expect((await rate())?.rate).toBe(1.41);
  now += EXCHANGE_RATE_TTL_MS;
  await rate();
  expect(logCaughtError).toHaveBeenCalledTimes(1);
  expect(logCaughtError).toHaveBeenCalledWith("client_exchange_rate_stale", expect.any(Error));
});
