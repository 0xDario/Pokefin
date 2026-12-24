import { fetchPortfolioHistory, PortfolioApiError } from "../portfolioApi";

const fetchMock = jest.fn();
const originalFetch = global.fetch;
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => {
  global.fetch = originalFetch;
});

describe("fetchPortfolioHistory", () => {
  it("GETs /api/portfolio/history with the app header and returns points", async () => {
    const points = [{ date: "2026-09-28", value: 5, priced_products: 1, held_products: 1 }];
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ points }) });
    const controller = new AbortController();
    await expect(fetchPortfolioHistory(30, controller.signal)).resolves.toEqual(points);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/portfolio/history?days=30");
    expect(init).toMatchObject({
      method: "GET",
      headers: { "x-pokefin-request": "1" },
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
  });

  it("throws PortfolioApiError carrying the status (501 drives the fallback)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 501, json: async () => ({ error: "x" }) });
    await expect(fetchPortfolioHistory(30)).rejects.toMatchObject({ name: "PortfolioApiError", status: 501 });
  });

  it("throws the session message on 401", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    const err = await fetchPortfolioHistory(30).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PortfolioApiError);
    expect((err as PortfolioApiError).message).toBe("Your session has expired. Please sign in again.");
  });

  it("returns [] when the body has no points array", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    await expect(fetchPortfolioHistory(7)).resolves.toEqual([]);
  });
});
