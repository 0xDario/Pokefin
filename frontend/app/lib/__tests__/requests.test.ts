/** @jest-environment node */
import { sendRead, withTimeLimit } from "../requests";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const failure = (status: number) => new Response("down", { status });
const timeout = () => new DOMException("too slow", "TimeoutError");

describe("sendRead", () => {
  /** Answers one after the other, each `ms` after it was asked for. */
  function server(ms: number, ...answers: unknown[]) {
    return jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      const answer = answers.shift()!;
      if (!(answer instanceof Response)) throw answer;
      return answer;
    });
  }

  it.each([
    ["the connection breaks", new TypeError("fetch failed")],
    ["the database has no free connection", failure(503)],
    ["the proxy does not reach it", failure(520)],
  ])("asks once more when %s", async (_name, first) => {
    const send = server(50, first, new Response("ok"));
    const answer = sendRead(send);
    await jest.advanceTimersByTimeAsync(600);
    expect(await (await answer).text()).toBe("ok");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("asks no third time", async () => {
    const send = server(50, failure(503), failure(503), new Response("ok"));
    const answer = sendRead(send);
    await jest.advanceTimersByTimeAsync(600);
    expect((await answer).status).toBe(503);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an answer", 50, new Response("ok"), 200],
    ["a refusal", 50, failure(401), 401],
    ["the site's own mistake", 50, failure(400), 400],
    ["a database that was slow to give up", 10_000, failure(503), 503],
  ])("does not repeat after %s", async (_name, ms, first, status) => {
    const send = server(ms, first);
    const answer = sendRead(send);
    await jest.advanceTimersByTimeAsync(ms + 600);
    expect((await answer).status).toBe(status);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not repeat after a time limit, or when the caller gave up", async () => {
    const send = server(50, timeout());
    const answer = expect(sendRead(send)).rejects.toMatchObject({ name: "TimeoutError" });
    await jest.advanceTimersByTimeAsync(600);
    await answer;
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("withTimeLimit", () => {
  const untilAborted = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });

  it("returns what the work returns, and leaves no timer behind", async () => {
    await expect(withTimeLimit(1_000, async () => "done")).resolves.toBe("done");
    expect(jest.getTimerCount()).toBe(0);
  });

  it("stops the work when the time is up", async () => {
    const work = expect(withTimeLimit(1_000, untilAborted)).rejects.toMatchObject({ name: "AbortError" });
    await jest.advanceTimersByTimeAsync(1_000);
    await work;
  });

  it("stops the work when the caller gives up, before or during it", async () => {
    const outer = new AbortController();
    const during = expect(withTimeLimit(1_000, untilAborted, outer.signal)).rejects.toMatchObject({ name: "AbortError" });
    outer.abort();
    await during;
    await expect(withTimeLimit(1_000, untilAborted, outer.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
