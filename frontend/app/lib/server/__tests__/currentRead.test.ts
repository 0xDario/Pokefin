/** @jest-environment node */
jest.mock("server-only", () => ({}));

/** Entries by key and arguments, as Next stores them. The hook's tag deletes them. */
const mockEntries = new Map<string, unknown>();
jest.mock("next/cache", () => ({
  unstable_cache: (read: (...args: unknown[]) => Promise<unknown>, key: string[]) => async (...args: unknown[]) => {
    const id = `${key}:${JSON.stringify(args)}`;
    if (!mockEntries.has(id)) mockEntries.set(id, await read(...args));
    return mockEntries.get(id);
  },
}));

import { MARKET_CACHE_SECONDS } from "../../cachePeriod";
import { CURRENT_READ_WAIT_MS, currentRead } from "../currentRead";

const read = jest.fn<Promise<string>, []>();
const kept = jest.fn<Promise<string>, []>();
const current = currentRead("prices", read, kept);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-26T12:00:00Z") });
  mockEntries.clear();
  read.mockReset().mockResolvedValue("new");
  kept.mockReset().mockResolvedValue("old");
});
afterEach(() => jest.useRealTimers());

it("reads again after a scrape instead of handing out what the pages still keep", async () => {
  expect(await current()).toBe("new");
  read.mockResolvedValue("newer");
  expect(await current()).toBe("new"); // from its own entry
  mockEntries.clear(); // what the hook does
  expect(await current()).toBe("newer");
});

it("reads again when the hook never came and the entry is a period old", async () => {
  await current();
  read.mockResolvedValue("newer");
  jest.setSystemTime(Date.now() + MARKET_CACHE_SECONDS * 1000);
  expect(await current()).toBe("newer");
});

it("falls back on what the pages keep when the read fails", async () => {
  read.mockRejectedValue(new Error("timeout"));
  expect(await current()).toBe("old");
  read.mockResolvedValue("new");
  expect(await current()).toBe("new"); // the failure was not kept
});

it("does not wait for a database that hangs", async () => {
  read.mockReturnValue(new Promise(() => {}));
  const answer = current();
  await jest.advanceTimersByTimeAsync(CURRENT_READ_WAIT_MS);
  expect(await answer).toBe("old");
});

it("waits only as long as the caller can", async () => {
  read.mockReturnValue(new Promise(() => {}));
  const answer = current(1_000);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(await Promise.race([answer, "still waiting"])).toBe("old");
});

it("fails when there is no answer at all, in time too", async () => {
  read.mockRejectedValue(new Error("timeout"));
  kept.mockRejectedValue(new Error("timeout"));
  await expect(current()).rejects.toThrow("timeout");

  read.mockReturnValue(new Promise(() => {}));
  kept.mockReturnValue(new Promise(() => {}));
  const answer = expect(current()).rejects.toThrow("no answer in time");
  await jest.advanceTimersByTimeAsync(CURRENT_READ_WAIT_MS);
  await answer;
});
