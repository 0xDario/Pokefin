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
const NETWORK = "Network error. Check your connection and try again.";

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

it("addHolding tells saved, already saved and failed apart", async () => {
  for (const [status, name] of [[201, "inserted"], [200, "duplicate"]] as const) {
    fetchMock.mockResolvedValueOnce(answer(status, { status: name, holding: HOLDING }));
    expect(await addHolding(INPUT)).toEqual({ status: name, holding: HOLDING });
  }
  fetchMock.mockResolvedValueOnce(answer(400, { error: "X" }));
  expect(await addHolding(INPUT)).toEqual({ status: "error", message: "X" });
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await addHolding(INPUT)).toEqual({ status: "error", message: NETWORK });
});

it("updateHolding and deleteHolding report failure", async () => {
  fetchMock.mockResolvedValueOnce(answer(200, { holding: HOLDING }));
  expect(await updateHolding(5, { quantity: 1 })).toEqual({ ok: true, holding: HOLDING });
  fetchMock.mockResolvedValueOnce(answer(404, { error: "Holding not found" }));
  expect(await updateHolding(5, { quantity: 1 })).toEqual({ ok: false, message: "Holding not found" });
  fetchMock.mockResolvedValueOnce(answer(404));
  expect(await deleteHolding(5)).toBe(false);
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await deleteHolding(5)).toBe(false);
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

  it("throws when a later chunk fails", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { results: [] })).mockResolvedValueOnce(answer(500));
    await expect(importHoldingRows(Array(300).fill(INPUT))).rejects.toMatchObject({ status: 500 });
    expect(sizes()).toEqual([250, 50]);
  });
});
