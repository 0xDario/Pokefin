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
  /** What the check gets, when that is not the same. */
  let checkAnswer: Answer | null;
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
    checkAnswer = null;
    fetchMock = jest.fn(
      (url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const { after, status, code } = answers[url] ?? ((isCheck(url) && checkAnswer) || answer);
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

  const isCheck = (url: string) => url.includes("/rest/v1/product_price_history?");
  /** What was asked since the last call, without the checks, and how many of those. */
  function takeAsked() {
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    fetchMock.mockClear();
    const reads = urls.filter((url) => !isCheck(url));
    return { reads, checks: urls.length - reads.length };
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
    // The check is sent after 1 s and gets 4 s at most.
    ["never answers", HANGS, 8_000, 8_000],
    ["has no free connection", POOL_FULL, 5_000, 5_000],
    ["cancels every statement", CANCELLED, 3_000, 4_000],
  ])("nobody waits after a read when it %s", async (_name, failure, firstWait, queuedWait) => {
    const database = freshDatabase();
    answer = failure;
    // Twelve pages at the same moment. The first four hold every slot.
    const together = await read(database, 12);
    expect(together.map(({ ms }) => ms)).toEqual([...Array(4).fill(firstWait), ...Array(8).fill(queuedWait)]);
    expect(takeAsked()).toEqual({ reads: ["page 0", "page 1", "page 2", "page 3"], checks: 1 });
    expect(await database.isDatabasePaused()).toBe(true);

    expect(await read(database, 12)).toEqual(Array(12).fill({ end: "Error", ms: 0 }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["cancelled", CANCELLED],
    ["never answered", HANGS],
  ])("goes on with a product page when only the heavy queries are %s", async (_name, failure) => {
    const database = freshDatabase();
    answer = WELL;
    answers = { summaries: failure, volume: failure, history: failure, tables: failure };
    // As /market sends them, and then the tables in place of the summaries.
    await read(database, 4, ["exchange rate", "summaries", "volume", "history"]);
    await read(database, 1, ["tables"]);
    expect(await database.isDatabasePaused()).toBe(false);
    expect(await read(database, 3, ["volume", "history 31", "sales 31"])).toEqual([
      { end: "Error", ms: 0 },
      { end: 200, ms: 80 },
      { end: 200, ms: 80 },
    ]);
  });

  it("does not take a heavy query after the pause for the whole database", async () => {
    const database = freshDatabase();
    answer = HANGS;
    await read(database);
    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    answer = WELL;
    answers = { summaries: CANCELLED };
    expect((await read(database, 1, ["summaries"]))[0].end).toBe(500);
    expect((await read(database, 1, ["history 31"]))[0].end).toBe(200);
  });

  // Vercel stops a server that has nothing left to answer, also in the middle of a request.
  describe("on a server that is put to sleep between two visitors", () => {
    it("has no check running once the read that asked for it is answered", async () => {
      const database = freshDatabase();
      answers = { summaries: { after: 1_200, status: 200 } };
      checkAnswer = HANGS;
      const given = database.limitedFetch("summaries");
      await jest.advanceTimersByTimeAsync(1_200);
      expect((await given).status).toBe(200);
      const [, { signal }] = fetchMock.mock.calls.find(([url]) => isCheck(url))!;
      expect(signal.aborted).toBe(true);
      // Nobody has to wait for the end of it either.
      expect(await database.isDatabasePaused()).toBe(false);
    });

    it("does not take the time it slept for a slow answer", async () => {
      const database = freshDatabase();
      answers = { sales: { after: 1_500, status: 500, code: "57014" }, volume: HANGS };
      checkAnswer = HANGS;
      const given = Promise.allSettled([database.limitedFetch("sales"), database.limitedFetch("volume")]);
      await jest.advanceTimersByTimeAsync(1_600);
      jest.setSystemTime(Date.now() + 10 * 60_000);
      // Awake again: what was still open is given up at once.
      await jest.advanceTimersByTimeAsync(8_000);
      await given;
      expect(await database.isDatabasePaused()).toBe(false);
      answers = {};
      expect(await read(database, 2, ["volume", "history 31"])).toEqual(Array(2).fill({ end: 200, ms: 80 }));
    });
  });

  describe("when everything is answered, but slowly", () => {
    // The check gives up after 4 s. A read may take 8 s, so it still tells better.
    it.each([4_500, 6_000])("asks for everything else after a read that took %i ms", async (after) => {
      const database = freshDatabase();
      answer = { after, status: 200 };
      expect(await read(database, 1, ["summaries"])).toEqual([{ end: 200, ms: after }]);
      expect(await database.isDatabasePaused()).toBe(false);
      expect(await read(database, 3)).toEqual(Array(3).fill({ end: 200, ms: after }));
    });

    it("makes no read wait longer than for its own answer", async () => {
      const database = freshDatabase();
      answer = { after: 1_500, status: 200 };
      const given = (async () => {
        const from = Date.now();
        // One after the other, as /market reads its history figures.
        for (let i = 0; i < 7; i++) await database.limitedFetch(`page ${i}`);
        return Date.now() - from;
      })();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(await given).toBe(7 * 1_500);
    });
  });

  it("tells whoever asks during a check how it ends", async () => {
    const database = freshDatabase();
    answer = CANCELLED;
    const given = database.limitedFetch("summaries").then(() => database.isDatabasePaused());
    // It is cancelled at 3 s, and the check that began at 1 s ends at 4 s.
    await jest.advanceTimersByTimeAsync(4_000);
    expect(await given).toBe(true);
  });

  it("goes on with everything else when one query is cancelled", async () => {
    const database = freshDatabase();
    answer = WELL;
    answers = { volume: CANCELLED };
    expect(await read(database, 1, ["volume"])).toEqual([{ end: 500, ms: 3_000 }]);
    expect(await database.isDatabasePaused()).toBe(false);
    expect(takeAsked()).toEqual({ reads: ["volume"], checks: 1 });
    // The slow one is not asked again: nobody waits 3 s for it a second time.
    expect(await read(database, 3, ["volume", "history 31", "sales 31"])).toEqual([
      { end: "Error", ms: 0 },
      { end: 200, ms: 80 },
      { end: 200, ms: 80 },
    ]);
    expect(takeAsked()).toEqual({ reads: ["history 31", "sales 31"], checks: 0 });

    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    answers = {};
    expect((await read(database, 1, ["volume"]))[0].end).toBe(200);
  });

  it("asks once after the pause, and goes on as before when that is answered", async () => {
    const database = freshDatabase();
    answer = HANGS;
    await read(database);
    jest.setSystemTime(Date.now() + database.PAUSE_MS);

    // Still gone: one small read finds out, and the page waits no longer than that.
    takeAsked();
    expect(await read(database, 6)).toEqual(Array(6).fill({ end: "Error", ms: database.CHECK_TIMEOUT_MS }));
    expect(takeAsked()).toEqual({ reads: [], checks: 1 });
    expect(await database.isDatabasePaused()).toBe(true);

    jest.setSystemTime(Date.now() + database.PAUSE_MS);
    answer = WELL;
    expect((await read(database, 6)).map(({ end }) => end)).toEqual(Array(6).fill(200));
    expect(takeAsked()).toMatchObject({ reads: { length: 6 }, checks: 1 });
    expect(await database.isDatabasePaused()).toBe(false);
    await read(database);
    expect(takeAsked().checks).toBe(0);
  });

  it("goes on asking a database that says at once that it is down", async () => {
    const database = freshDatabase();
    answer = { after: 10, status: 503, code: "PGRST001" };
    await read(database, 4);
    expect(await database.isDatabasePaused()).toBe(false);
    answer = WELL;
    expect((await read(database))[0].end).toBe(200);
  });

  it("does not take a caller's own limit for a failure of the database", async () => {
    const database = freshDatabase();
    answer = HANGS;
    checkAnswer = WELL;
    const controller = new AbortController();
    const given = database.limitedFetch("x", { signal: controller.signal }).catch((error: Error) => error.name);
    await jest.advanceTimersByTimeAsync(5_000);
    controller.abort();
    expect(await given).toBe("AbortError");
    answer = WELL;
    expect((await read(database, 1, ["x"]))[0].end).toBe(200);
  });

  it("never pauses in a build, and gives each read the time the database may take", async () => {
    const database = freshDatabase("phase-production-build");
    answer = { after: 13_000, status: 504, code: "PGRST003" };
    expect(await read(database)).toEqual([{ end: 504, ms: 13_000 }]);
    expect(await database.isDatabasePaused()).toBe(false);
    answer = { after: 12_500, status: 200 };
    expect(await read(database)).toEqual([{ end: 200, ms: 12_500 }]);
  });
});
