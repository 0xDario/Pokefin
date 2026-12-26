/** @jest-environment node */
jest.mock("server-only", () => ({}));
jest.mock("../logger", () => ({ logWarning: jest.fn() }));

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

describe("when the database does not answer", () => {
  type Answer = { after: number; status?: number; code?: string };
  const HANGS: Answer = { after: Infinity };
  const WELL: Answer = { after: 80, status: 200 };
  const POOL_FULL: Answer = { after: 5_000, status: 504, code: "PGRST003" };
  const CANCELLED: Answer = { after: 3_000, status: 500, code: "57014" };
  let answer: Answer;
  /** For the queries that fare differently. */
  let answers: Record<string, Answer>;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    // The real one does not follow the fake clock.
    jest.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    answers = {};
    fetchMock = jest.fn(
      (url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const { after, status, code } = answers[url] ?? answer;
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
          if (after !== Infinity) setTimeout(() => resolve(Response.json({ code }, { status })), after);
        })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** The module anew: its state is that of one server process. */
  function freshDatabase(phase?: string) {
    const before = process.env.NEXT_PHASE;
    if (phase) process.env.NEXT_PHASE = phase;
    let loaded!: typeof import("../marketDatabase");
    jest.isolateModules(() => {
      loaded = jest.requireActual("../marketDatabase");
    });
    if (before === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = before;
    return loaded;
  }

  /** Different queries side by side: how each ended, and after how long. */
  async function read({ limitedFetch }: typeof import("../marketDatabase"), count = 1, names?: string[]) {
    const from = Date.now();
    const queries = names ?? Array.from({ length: count }, (_, i) => `page ${i}`);
    const ends = Promise.all(
      queries.map((query) =>
        limitedFetch(query).then(
          ({ status }) => ({ end: status as number | string, ms: Date.now() - from }),
          (error: Error) => ({ end: error.name, ms: Date.now() - from })
        )
      )
    );
    await jest.advanceTimersByTimeAsync(60_000 * queries.length);
    jest.setSystemTime(from + Math.max(...(await ends).map(({ ms }) => ms)));
    return ends;
  }

  it.each([
    ["never answers", HANGS, 8_000, 0],
    ["has no free connection", POOL_FULL, 5_000, 0],
    // The first one cancelled says nothing about the others yet, so one more is asked.
    ["cancels every statement", CANCELLED, 3_000, 1],
  ])("nobody waits after a read when it %s", async (_name, failure, firstWait, askedMore) => {
    const database = freshDatabase();
    answer = failure;
    // Twelve pages at the same moment. The first four hold every slot.
    const together = await read(database, 12);
    expect(together.map(({ ms }) => ms).sort((a, b) => a - b)).toEqual([
      ...Array(12 - askedMore).fill(firstWait),
      ...Array(askedMore).fill(2 * firstWait),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_OPEN_READS + askedMore);
    expect(database.isDatabasePaused()).toBe(true);

    expect(await read(database, 12)).toEqual(Array(12).fill({ end: "Error", ms: 0 }));
    expect(fetchMock).toHaveBeenCalledTimes(MAX_OPEN_READS + askedMore);
  });

  it("goes on with everything else when one query is cancelled", async () => {
    const database = freshDatabase();
    answer = WELL;
    answers = { volume: CANCELLED };
    expect(await read(database, 1, ["volume"])).toEqual([{ end: 500, ms: 3_000 }]);
    expect(database.isDatabasePaused()).toBe(false);
    fetchMock.mockClear();
    // The slow one is not asked again: nobody waits 3 s for it a second time.
    expect(await read(database, 3, ["volume", "history 31", "sales 31"])).toEqual([
      { end: "Error", ms: 0 },
      { end: 200, ms: 80 },
      { end: 200, ms: 80 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    answers = {};
    expect((await read(database, 1, ["volume"]))[0].end).toBe(200);
  });

  it("goes on when several heavy queries are cancelled while light ones are answered", async () => {
    const database = freshDatabase();
    answer = WELL;
    answers = { summaries: CANCELLED, volume: CANCELLED };
    await read(database, 3, ["summaries", "volume", "exchange rate"]);
    expect(database.isDatabasePaused()).toBe(false);
    expect((await read(database, 1, ["history 31"]))[0].end).toBe(200);
  });

  it("stops asking when a second query is cancelled and none was answered since the first", async () => {
    const database = freshDatabase();
    answer = CANCELLED;
    await read(database, 1, ["summaries"]);
    expect(database.isDatabasePaused()).toBe(false);
    await read(database, 1, ["history 31"]);
    expect(database.isDatabasePaused()).toBe(true);
    expect(await read(database, 1, ["sales 31"])).toEqual([{ end: "Error", ms: 0 }]);

    // One more cancelled query is enough to stay away, until one is answered.
    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    expect((await read(database, 6)).map(({ ms }) => ms)).toEqual(Array(6).fill(3_000));
    expect(database.isDatabasePaused()).toBe(true);
    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    answer = WELL;
    await read(database, 1, ["history 32"]);
    answer = CANCELLED;
    await read(database, 1, ["summaries"]);
    expect(database.isDatabasePaused()).toBe(false);
  });

  it("asks once after the pause, and goes on as before when that is answered", async () => {
    const database = freshDatabase();
    answer = HANGS;
    await read(database);
    jest.setSystemTime(Date.now() + database.PAUSE_MS);

    // Still gone: one read finds out, the rest of the page waits no longer than that.
    fetchMock.mockClear();
    expect((await read(database, 6)).map(({ ms }) => ms)).toEqual(Array(6).fill(database.TRIAL_TIMEOUT_MS));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(database.isDatabasePaused()).toBe(true);

    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    fetchMock.mockClear();
    answer = WELL;
    expect((await read(database, 6)).map(({ end }) => end)).toEqual(Array(6).fill(200));
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(database.isDatabasePaused()).toBe(false);
  });

  it("goes on asking a database that says at once that it is down", async () => {
    const database = freshDatabase();
    answer = { after: 10, status: 503, code: "PGRST001" };
    await read(database, 4);
    expect(database.isDatabasePaused()).toBe(false);
    answer = WELL;
    expect((await read(database))[0].end).toBe(200);
  });

  it("does not take a caller's own limit for a failure of the database", async () => {
    const database = freshDatabase();
    answer = HANGS;
    const controller = new AbortController();
    const given = database.limitedFetch("x", { signal: controller.signal }).catch((error: Error) => error.name);
    await jest.advanceTimersByTimeAsync(5_000);
    controller.abort();
    expect(await given).toBe("AbortError");
    expect(database.isDatabasePaused()).toBe(false);
  });

  it("never pauses in a build, and gives each read the time the database may take", async () => {
    const database = freshDatabase("phase-production-build");
    answer = { after: 13_000, status: 504, code: "PGRST003" };
    expect(await read(database)).toEqual([{ end: 504, ms: 13_000 }]);
    expect(database.isDatabasePaused()).toBe(false);
    answer = { after: 12_500, status: 200 };
    expect(await read(database)).toEqual([{ end: 200, ms: 12_500 }]);
  });
});
