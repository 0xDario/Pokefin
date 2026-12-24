import { act, renderHook, waitFor } from "@testing-library/react";
import type { HoldingWithProduct, PortfolioHistoryPoint } from "../types";

jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" } }),
}));
jest.mock("../../../lib/portfolioApi", () => {
  class PortfolioApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return { fetchPortfolio: jest.fn(), PortfolioApiError };
});
jest.mock("../../../lib/portfolio", () => ({
  getPortfolioHistory: jest.fn(),
  calculatePortfolioSummary: jest.fn(() => ({
    total_cost_basis: 0,
    priced_cost_basis: 0,
    total_current_value: 0,
    total_gain_loss: 0,
    total_gain_loss_percent: 0,
    holdings_count: 0,
    unpriced_holdings_count: 0,
    unique_products_count: 0,
  })),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { fetchPortfolio, PortfolioApiError } from "../../../lib/portfolioApi";
import { getPortfolioHistory } from "../../../lib/portfolio";
import { logCaughtError } from "../../../lib/logger";
import { usePortfolioData } from "../hooks/usePortfolioData";

const fetchPortfolioMock = fetchPortfolio as jest.Mock;
const historyMock = getPortfolioHistory as jest.Mock;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const point = (date: string): PortfolioHistoryPoint => ({ date, value: 1, priced_products: 1, held_products: 1 });
const PORTFOLIO = { id: 7, user_id: "user-1", name: "My Portfolio", created_at: "", updated_at: "" };
const HOLDING = { id: 1, product_id: 42 } as HoldingWithProduct;

beforeEach(() => {
  jest.clearAllMocks();
  fetchPortfolioMock.mockResolvedValue({ portfolio: PORTFOLIO, holdings: [HOLDING] });
});

it("keeps the newest timeframe's history when an older request resolves last", async () => {
  const initial = deferred<PortfolioHistoryPoint[]>();
  const slow1Y = deferred<PortfolioHistoryPoint[]>();
  const fast7D = deferred<PortfolioHistoryPoint[]>();
  historyMock.mockImplementation((_id: number, days: number) =>
    days === 30 ? initial.promise : days === 365 ? slow1Y.promise : fast7D.promise
  );

  const { result } = renderHook(() => usePortfolioData());
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => initial.resolve([point("2026-08-27")]));

  act(() => result.current.setTimeframe("1Y"));
  act(() => result.current.setTimeframe("7D"));
  await act(async () => fast7D.resolve([point("2026-09-20")]));
  await act(async () => slow1Y.resolve([point("2025-09-20")]));

  expect(result.current.timeframe).toBe("7D");
  expect(result.current.history).toEqual([point("2026-09-20")]);
  expect(result.current.historyLoading).toBe(false);
  // The 1Y request was aborted, not merely ignored.
  const oneYearCall = historyMock.mock.calls.find((c) => c[1] === 365)!;
  expect((oneYearCall[3] as AbortSignal).aborted).toBe(true);
});

const holding = (id: number) => ({ id, product_id: 42 }) as HoldingWithProduct;

async function ready() {
  const view = renderHook(() => usePortfolioData());
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

/** Give every history request its own promise, resolved by the test. */
function manualHistory() {
  const requests: Array<{ days: number; signal: AbortSignal; resolve: (p: PortfolioHistoryPoint[]) => void }> = [];
  historyMock.mockImplementation((_id: number, days: number, _h: unknown, signal: AbortSignal) => {
    const d = deferred<PortfolioHistoryPoint[]>();
    requests.push({ days, signal, resolve: d.resolve });
    return d.promise;
  });
  return requests;
}

it("never reloads the portfolio or its spinner on a range change", async () => {
  historyMock.mockResolvedValue([point("a")]);
  const { result } = await ready();
  for (const range of ["7D", "1Y", "3M"] as const) {
    await act(async () => result.current.setTimeframe(range));
    expect(result.current.loading).toBe(false);
  }
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
});

it("keeps the old chart while a new range loads", async () => {
  const requests = manualHistory();
  const { result } = await ready();
  await act(async () => requests[0].resolve([point("a")]));
  act(() => result.current.setTimeframe("7D"));
  expect(result.current.historyLoading).toBe(true);
  expect(result.current.history).toEqual([point("a")]);
});

it("applies saved and deleted holdings without a refetch", async () => {
  historyMock.mockResolvedValue([point("a")]);
  const { result } = await ready();
  await act(async () => result.current.applyHoldingSaved(holding(2)));
  expect(result.current.holdings.map((h) => h.id)).toEqual([2, 1]);
  expect(historyMock.mock.calls.at(-1)![2]).toBe(result.current.holdings);
  await act(async () => result.current.applyHoldingSaved({ ...holding(1), quantity: 9 }));
  expect(result.current.holdings.map((h) => [h.id, h.quantity])).toEqual([[2, undefined], [1, 9]]);
  await act(async () => result.current.applyHoldingDeleted(1));
  expect(result.current.holdings.map((h) => h.id)).toEqual([2]);
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
});

it("serves a range already viewed from cache until the holdings change", async () => {
  const requests = manualHistory();
  const { result } = await ready();
  await act(async () => requests[0].resolve([point("a")]));
  act(() => result.current.setTimeframe("7D"));
  await act(async () => requests[1].resolve([point("b")]));
  act(() => result.current.setTimeframe("1M"));
  expect(result.current.history).toEqual([point("a")]);
  expect(result.current.historyLoading).toBe(false);
  expect(requests).toHaveLength(2);
  act(() => result.current.applyHoldingSaved(holding(2)));
  expect(requests).toHaveLength(3);
  expect(requests[2].days).toBe(30);
});

it("does not cache an empty result", async () => {
  const requests = manualHistory();
  const { result } = await ready();
  await act(async () => requests[0].resolve([]));
  act(() => result.current.setTimeframe("7D"));
  await act(async () => requests[1].resolve([point("b")]));
  act(() => result.current.setTimeframe("1M"));
  expect(requests.map((r) => r.days)).toEqual([30, 7, 30]);
});

it.each([
  [new PortfolioApiError("x", 401), "Your session has expired. Please sign in again."],
  [new PortfolioApiError("x", 503), "Service temporarily unavailable. Please try again."],
  [new Error("boom"), "Failed to load portfolio"],
])("shows a fixed message for %p and recovers on refresh", async (failure, message) => {
  historyMock.mockResolvedValue([]);
  fetchPortfolioMock.mockRejectedValueOnce(failure);
  const { result } = await ready();
  expect(result.current.error).toBe(message);
  act(() => result.current.refresh());
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.portfolio).not.toBeNull());
  expect(result.current.error).toBeNull();
});

it.each([
  [new Error("timeout"), "failed"],
  [new PortfolioApiError("x", 500), "failed"],
  [new PortfolioApiError("x", 401), "session-expired"],
])("reports %p on the history request, and a retry recovers", async (failure, reported) => {
  historyMock.mockRejectedValueOnce(failure);
  const { result } = await ready();
  await waitFor(() => expect(result.current.historyLoading).toBe(false));
  expect(result.current.history).toEqual([]);
  expect(result.current.historyError).toBe(reported);
  expect(logCaughtError).toHaveBeenCalledWith("portfolio_history_fetch_failed", failure);

  const second = deferred<PortfolioHistoryPoint[]>();
  historyMock.mockReturnValueOnce(second.promise);
  act(() => result.current.retryHistory());
  expect(result.current.historyLoading).toBe(true);
  expect(result.current.historyError).toBeNull();
  await act(async () => second.resolve([point("a")]));
  expect(result.current.history).toEqual([point("a")]);
  expect(result.current.historyLoading).toBe(false);
});

it("goes back to a chart already loaded after another range failed", async () => {
  historyMock.mockResolvedValueOnce([point("month")]).mockRejectedValue(new Error("timeout"));
  const { result } = await ready();
  await waitFor(() => expect(result.current.history).toEqual([point("month")]));
  await act(async () => result.current.setTimeframe("1Y"));
  expect(result.current.historyError).toBe("failed");
  act(() => result.current.setTimeframe("1M"));
  expect(result.current.historyError).toBeNull();
  expect(result.current.history).toEqual([point("month")]);
});

it("ends on the chosen range when a delete overlaps a range change", async () => {
  fetchPortfolioMock.mockResolvedValue({ portfolio: PORTFOLIO, holdings: [holding(1), holding(2)] });
  const requests = manualHistory();
  const { result } = await ready();
  act(() => result.current.applyHoldingDeleted(1));
  act(() => result.current.setTimeframe("1Y"));
  expect(requests.map((r) => [r.days, r.signal.aborted])).toEqual([[30, true], [30, true], [365, false]]);
  await act(async () => requests[2].resolve([point("year")]));
  await act(async () => requests[1].resolve([point("month")]));
  expect(result.current.history).toEqual([point("year")]);
  expect(result.current.historyLoading).toBe(false);
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
});

it("aborts the load on unmount", async () => {
  const load = deferred<unknown>();
  fetchPortfolioMock.mockReturnValue(load.promise);
  const { unmount } = renderHook(() => usePortfolioData());
  unmount();
  expect((fetchPortfolioMock.mock.calls[0][0] as AbortSignal).aborted).toBe(true);
  await act(async () => load.resolve({ portfolio: PORTFOLIO, holdings: [] }));
  expect(logCaughtError).not.toHaveBeenCalled();
});

it("does not lose a change made while a background refresh is running", async () => {
  historyMock.mockResolvedValue([]);
  const { result } = await ready();
  const stale = deferred<unknown>();
  fetchPortfolioMock.mockReturnValueOnce(stale.promise);
  fetchPortfolioMock.mockResolvedValue({ portfolio: PORTFOLIO, holdings: [holding(2), holding(1)] });
  act(() => result.current.refresh());
  await act(async () => result.current.applyHoldingSaved(holding(2)));
  // The refresh read the database before holding 2 was saved.
  await act(async () => stale.resolve({ portfolio: PORTFOLIO, holdings: [holding(1)] }));
  expect(result.current.holdings.map((h) => h.id)).toEqual([2, 1]);
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(3);
});
