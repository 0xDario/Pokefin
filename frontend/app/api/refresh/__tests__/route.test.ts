/** @jest-environment node */
jest.mock("server-only", () => ({}));
/** What Next has stored, by key and arguments. On Vercel it outlives a release. */
const mockStored = new Map<string, unknown>();
jest.mock("next/cache", () => ({
  revalidateTag: jest.fn(),
  unstable_cache: (read: (...args: unknown[]) => Promise<unknown>, key: string[]) => async (...args: unknown[]) => {
    const id = JSON.stringify([key, args]);
    if (!mockStored.has(id)) mockStored.set(id, await read(...args));
    return mockStored.get(id);
  },
}));
jest.mock("next/server", () => ({ ...jest.requireActual("next/server"), after: jest.fn() }));
const mockRead = jest.fn();
jest.mock("../../../lib/marketDatabase", () => ({
  createMarketDataSupabaseClient: () => ({
    from: (table: string) => {
      const query = { select: () => query, order: () => query, limit: async () => mockRead(table) };
      return query;
    },
  }),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { GET } from "../route";

const frontend = path.join(__dirname, "../../../..");
const FIVE_MINUTES = 5 * 60_000;
const answers: Record<string, { data: unknown; error: unknown }> = {};
const expired = () => (revalidateTag as jest.Mock).mock.calls.map(([tag]) => tag as string);
const EVERYTHING = ["market-products", "set-analytics", "exchange-rate", "market-pages", "current-data"];

/** Vercel's next call, five minutes later. */
async function check() {
  jest.setSystemTime(Date.now() + FIVE_MINUTES);
  (revalidateTag as jest.Mock).mockClear();
  (after as jest.Mock).mockClear();
  const response = await GET();
  return { status: response.status, body: await response.json(), expired: expired() };
}

beforeEach(() => {
  jest.useFakeTimers({ now: Date.now() + FIVE_MINUTES });
  mockStored.clear();
  process.env.NEXT_PUBLIC_BUILD_ID = "a";
  answers.products = { data: [{ last_updated: "2026-12-27T20:02:42" }], error: null };
  answers.exchange_rates = { data: [{ recorded_at: "2026-12-24T00:00:00", usd_to_cad: 1.4339 }], error: null };
  mockRead.mockReset().mockImplementation((table: string) => answers[table]);
});
afterEach(() => {
  jest.useRealTimers();
  delete process.env.NEXT_PUBLIC_BUILD_ID;
});

it("has everything read again once for each new reading, and then leaves it alone", async () => {
  await check();
  await check();
  expect(await check()).toMatchObject({ status: 200, body: { refreshed: false }, expired: [] });
  answers.products.data = [{ last_updated: "2026-12-28T00:02:46" }];
  expect(await check()).toMatchObject({ body: { refreshed: true }, expired: EVERYTHING });
  // And once more, for a page that was in the making (cachePeriod.ts).
  expect(after).toHaveBeenCalledTimes(1);
  // Then, once, only what a failing database left incomplete just after that.
  expect(await check()).toMatchObject({ body: { refreshed: false }, expired: ["incomplete-pages"] });
  expect(await check()).toMatchObject({ body: { refreshed: false }, expired: [] });
});

it("does so after a release too: Vercel still has the data of the one before", async () => {
  await check();
  expect((await check()).body).toEqual({ refreshed: false });
  process.env.NEXT_PUBLIC_BUILD_ID = "b";
  expect(await check()).toMatchObject({ body: { refreshed: true }, expired: EVERYTHING });
  expect((await check()).body).toEqual({ refreshed: false });
});

it("notices a new exchange rate alone", async () => {
  await check();
  answers.exchange_rates.data = [{ recorded_at: "2026-12-28T00:00:00", usd_to_cad: 1.4401 }];
  expect((await check()).body).toEqual({ refreshed: true });
});

it("keeps the incomplete pages for a while when somebody calls right after a refresh", async () => {
  await check();
  (revalidateTag as jest.Mock).mockClear();
  jest.setSystemTime(Date.now() + 15_000);
  await GET();
  expect(expired()).toEqual([]);
});

it("asks the database once in ten seconds, however many call and whatever it answers", async () => {
  await Promise.all(Array.from({ length: 20 }, () => GET()));
  expect(mockRead).toHaveBeenCalledTimes(2);
  answers.products = { data: null, error: { code: "57014", message: "timeout" } };
  jest.setSystemTime(Date.now() + 10_000);
  const refused = await Promise.all(Array.from({ length: 20 }, () => GET()));
  expect(refused.map(({ status }) => status)).toEqual(Array(20).fill(503));
  expect(mockRead).toHaveBeenCalledTimes(4);
});

it.each(["products", "exchange_rates"])("throws nothing away when the read of %s fails, and tries again", async (table) => {
  await check();
  await check();
  const before = answers[table];
  answers[table] = { data: null, error: { code: "57014", message: "timeout" } };
  expect(await check()).toMatchObject({ status: 503, expired: [] });
  answers[table] = { ...before, data: [{ last_updated: "2026-12-28T00:02:46", recorded_at: "2026-12-28T00:00:00", usd_to_cad: 1.5 }] };
  expect((await check()).body).toEqual({ refreshed: true });
});

it("is what Vercel calls", () => {
  const { crons } = JSON.parse(readFileSync(path.join(frontend, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  expect(crons).toEqual([{ path: "/api/refresh", schedule: "*/5 * * * *" }]);
  expect(existsSync(path.join(frontend, "app", crons[0].path, "route.ts"))).toBe(true);
});
