import type { NewHoldingInput } from "../../components/Portfolio/types";
import { addHolding, deleteHolding, fetchPortfolio, importHoldingRows, updateHolding } from "../portfolioApi";

const fetchMock = jest.fn();
const realFetch = global.fetch;
beforeAll(() => { global.fetch = fetchMock as unknown as typeof fetch; });
afterAll(() => { global.fetch = realFetch; });
beforeEach(() => fetchMock.mockReset());

const answer = (status: number, body: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const INPUT = { product_id: 42 } as NewHoldingInput;
const HOLDING = { id: 5 };

it("identifies every request as coming from the app", async () => {
  fetchMock.mockResolvedValue(answer(200, { results: [] }));
  await fetchPortfolio();
  await addHolding(INPUT);
  await updateHolding(5, { quantity: 1 });
  await deleteHolding(5);
  await importHoldingRows([INPUT]);
  expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
    "GET /api/portfolio",
    "POST /api/portfolio/holdings",
    "PATCH /api/portfolio/holdings/5",
    "DELETE /api/portfolio/holdings/5",
    "POST /api/portfolio/import",
  ]);
  for (const [, init] of fetchMock.mock.calls) {
    expect(init.headers["x-pokefin-request"]).toBe("1");
    expect(init.credentials).toBe("same-origin");
  }
});

it("fetchPortfolio throws with the status", async () => {
  fetchMock.mockResolvedValue(answer(401));
  await expect(fetchPortfolio()).rejects.toMatchObject({
    name: "PortfolioApiError",
    status: 401,
    message: "Your session has expired. Please sign in again.",
  });
});

it.each([[201, "inserted"], [200, "duplicate"]])("addHolding returns the holding of a %i (%s)", async (status, name) => {
  fetchMock.mockResolvedValue(answer(status, { status: name, holding: HOLDING }));
  expect(await addHolding(INPUT)).toEqual(HOLDING);
});

it("names the account the page shows", async () => {
  fetchMock.mockResolvedValue(answer(200, { results: [] }));
  const account = { "x-pokefin-account": "user-1" };
  await fetchPortfolio(undefined, account);
  await addHolding(INPUT, account);
  await updateHolding(5, { quantity: 1 }, account);
  await deleteHolding(5, account);
  await importHoldingRows([INPUT], account);
  for (const [, init] of fetchMock.mock.calls) expect(init.headers).toMatchObject(account);
});

it.each([
  [400, { error: "X" }, "refused", "X"],
  [401, {}, "signedOut", "Your session has expired. Please sign in again."],
  [409, { error: "Other account", code: "accountChanged" }, "accountChanged", "Other account"],
  [429, {}, "refused", "Too many requests. Please wait a minute and try again."],
  [503, { error: "Unavailable" }, "refused", "Unavailable"],
  [503, null, "unclear", "We couldn't add this holding. Please try again."],
  [500, { error: "boom" }, "unclear", "We couldn't add this holding. Please try again."],
])("addHolding explains a %i", async (status, body, reason, message) => {
  fetchMock.mockResolvedValue(answer(status, body));
  await expect(addHolding(INPUT)).rejects.toMatchObject({ status, reason, message });
});

it("a request without an answer may have been carried out", async () => {
  fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
  const lost = { reason: "unclear", message: "We couldn't reach Pokéfin. Check your connection and try again." };
  await expect(addHolding(INPUT)).rejects.toMatchObject(lost);
  await expect(deleteHolding(5)).rejects.toMatchObject(lost);
});

it("gives up on a request that gets stuck", async () => {
  jest.useFakeTimers();
  fetchMock.mockImplementation(
    (_url, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
  );
  const failure = fetchPortfolio().catch((error: unknown) => error);
  jest.advanceTimersByTime(30_000);
  expect(await failure).toMatchObject({ reason: "unclear" });
  jest.useRealTimers();
});

it("passes on the caller's own abort", async () => {
  const controller = new AbortController();
  fetchMock.mockImplementation(async (_url, { signal }: { signal: AbortSignal }) => {
    controller.abort();
    expect(signal.aborted).toBe(true);
    throw new DOMException("aborted", "AbortError");
  });
  await expect(fetchPortfolio(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it("a holding that is already gone counts as deleted, but cannot be changed", async () => {
  fetchMock.mockResolvedValue(answer(404, { error: "Holding not found" }));
  await expect(deleteHolding(5)).resolves.toBeUndefined();
  await expect(updateHolding(5, { quantity: 1 })).rejects.toMatchObject({
    reason: "gone",
    message: "This holding was already deleted, in another tab or on another device.",
  });
});

describe("importHoldingRows", () => {
  const sizes = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).rows.length);

  it("sends chunks and re-bases the row index", async () => {
    fetchMock.mockImplementation(async (_url, init) =>
      answer(200, { results: JSON.parse(init.body).rows.map((_: unknown, index: number) => ({ index, status: "imported" })) })
    );
    const results = await importHoldingRows(Array(600).fill(INPUT));
    expect(sizes()).toEqual([250, 250, 100]);
    expect(results.map((r) => r.index)).toEqual(Array.from({ length: 600 }, (_, i) => i));
  });

  it("throws when a later chunk fails, and has reported the rows saved before", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(200, { results: [{ index: 249, status: "imported" }] }))
      .mockResolvedValueOnce(answer(200, { results: [{ index: 0, status: "duplicate" }] }))
      .mockResolvedValueOnce(answer(500));
    const onAnswer = jest.fn();
    await expect(importHoldingRows(Array(600).fill(INPUT), undefined, onAnswer)).rejects.toMatchObject({ status: 500 });
    expect(sizes()).toEqual([250, 250, 100]);
    expect(onAnswer.mock.calls).toEqual([
      [[{ index: 249, status: "imported" }]],
      [[{ index: 250, status: "duplicate" }]],
    ]);
  });
});
