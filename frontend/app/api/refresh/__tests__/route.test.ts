/** @jest-environment node */
jest.mock("server-only", () => ({}));
/** What Next has stored, by key and arguments. */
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
      const query = { select: () => query, order: () => query, limit: () => Promise.resolve(mockRead(table)) };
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
const answers: Record<string, { data: unknown; error: unknown }> = {};

async function check() {
  // Vercel's next call. The database is not asked again within the same ten seconds.
  jest.setSystemTime(Date.now() + 5 * 60_000);
  (revalidateTag as jest.Mock).mockClear();
  (after as jest.Mock).mockClear();
  const response = await GET();
  return { status: response.status, body: await response.json(), expired: (revalidateTag as jest.Mock).mock.calls.length };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-28T00:00:20Z") });
  mockStored.clear();
  answers.products = { data: [{ last_updated: "2026-12-27T20:02:42" }], error: null };
  answers.exchange_rates = { data: [{ recorded_at: "2026-12-24T00:00:00", usd_to_cad: 1.4339 }], error: null };
  mockRead.mockReset().mockImplementation((table: string) => answers[table]);
});
afterEach(() => jest.useRealTimers());

it("has everything read again once for each new reading, and then leaves it alone", async () => {
  // The first call after a release: Vercel still has the data of the one before.
  expect(await check()).toMatchObject({ status: 200, body: { refreshed: true }, expired: 5 });
  expect(await check()).toMatchObject({ body: { refreshed: false }, expired: 0 });
  answers.products.data = [{ last_updated: "2026-12-28T00:02:46" }];
  expect(await check()).toMatchObject({ body: { refreshed: true }, expired: 5 });
  // And once more, for a page that was in the making (cachePeriod.ts).
  expect(after).toHaveBeenCalledTimes(1);
  expect(await check()).toMatchObject({ body: { refreshed: false }, expired: 0 });
});

it("notices a new exchange rate alone", async () => {
  await check();
  answers.exchange_rates.data = [{ recorded_at: "2026-12-28T00:00:00", usd_to_cad: 1.4401 }];
  expect(await check()).toMatchObject({ body: { refreshed: true } });
});

it("asks the database once, however often a stranger calls", async () => {
  await check();
  mockRead.mockClear();
  for (let i = 0; i < 20; i += 1) await GET();
  expect(mockRead).not.toHaveBeenCalled();
});

it.each(["products", "exchange_rates"])("throws nothing away when the read of %s fails, and tries again", async (table) => {
  await check();
  const before = answers[table];
  answers[table] = { data: null, error: { code: "57014", message: "timeout" } };
  expect(await check()).toMatchObject({ status: 503, expired: 0 });
  answers[table] = { ...before, data: [{ last_updated: "2026-12-28T00:02:46", recorded_at: "2026-12-28T00:00:00", usd_to_cad: 1.5 }] };
  expect(await check()).toMatchObject({ body: { refreshed: true } });
});

it("is what Vercel calls", () => {
  const { crons } = JSON.parse(readFileSync(path.join(frontend, "vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
  expect(crons).toEqual([{ path: "/api/refresh", schedule: "*/5 * * * *" }]);
  expect(existsSync(path.join(frontend, "app", crons[0].path, "route.ts"))).toBe(true);
});
