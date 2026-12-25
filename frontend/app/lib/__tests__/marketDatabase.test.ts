/** @jest-environment node */
jest.mock("server-only", () => ({}));

import { createMarketDataSupabaseClient, limitedFetch, MAX_OPEN_READS } from "../marketDatabase";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

it("never has more than the allowed requests open, and answers all of them in order", async () => {
  let open = 0;
  let mostOpen = 0;
  const started: number[] = [];
  globalThis.fetch = (async (url: string) => {
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    started.push(Number(url));
    await new Promise((resolve) => setTimeout(resolve, 1));
    open -= 1;
    return new Response(url);
  }) as unknown as typeof fetch;

  const bodies = await Promise.all(
    Array.from({ length: 60 }, async (_, i) => (await limitedFetch(String(i))).text())
  );

  expect(mostOpen).toBe(MAX_OPEN_READS);
  expect(started).toEqual(Array.from({ length: 60 }, (_, i) => i));
  expect(bodies).toEqual(started.map(String));
});

it("gives the slot back when a request fails", async () => {
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  const failures = await Promise.allSettled(
    Array.from({ length: MAX_OPEN_READS * 3 }, () => limitedFetch("x"))
  );
  expect(failures.every(({ status }) => status === "rejected")).toBe(true);

  globalThis.fetch = (async () => new Response("ok")) as unknown as typeof fetch;
  expect(await (await limitedFetch("x")).text()).toBe("ok");
});

it("gives every request a time limit, and keeps the caller's own", async () => {
  const signals: Array<AbortSignal | null | undefined> = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    signals.push(init?.signal);
    return new Response("ok");
  }) as unknown as typeof fetch;
  const { signal } = new AbortController();
  await limitedFetch("x");
  await limitedFetch("x", { signal });
  expect(signals[0]).toBeInstanceOf(AbortSignal);
  expect(signals[1]).toBe(signal);
});

it("answers at once when the database is down, whatever Retry-After says", async () => {
  const fetchMock = jest.fn(async () =>
    Response.json(
      { code: "PGRST001", message: "Database connection error" },
      { status: 503, headers: { "Retry-After": "32" } }
    )
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const startedAt = Date.now();
  const { error, status } = await createMarketDataSupabaseClient().from("products").select("id");
  expect(status).toBe(503);
  expect(error?.code).toBe("PGRST001");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(Date.now() - startedAt).toBeLessThan(2_000);
});
