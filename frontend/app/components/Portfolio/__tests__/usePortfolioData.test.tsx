import { act, renderHook, waitFor } from "@testing-library/react";
import type { HoldingWithProduct, NewHoldingInput, PortfolioHistoryPoint, UpdateHolding } from "../types";

const mockAuth = {
  user: { id: "user-1" },
  accountHeaders: () => ({ "x-pokefin-account": "user-1" }),
  accountChanged: jest.fn(),
  sessionEnded: jest.fn(),
  refreshSession: jest.fn(async () => true),
};
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("../../../lib/portfolioApi", () => ({
  PortfolioApiError: jest.requireActual("../../../lib/portfolioApi").PortfolioApiError,
  fetchPortfolio: jest.fn(),
  fetchPortfolioHistory: jest.fn(),
  addHolding: jest.fn(),
  updateHolding: jest.fn(),
  deleteHolding: jest.fn(),
  importHoldingRows: jest.fn(),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));
const mockRate = jest.fn();
jest.mock("../../../lib/exchangeRate", () => ({ fetchLatestExchangeRateClient: () => mockRate() }));

import * as api from "../../../lib/portfolioApi";
import { logCaughtError } from "../../../lib/logger";
import { currencyWrapper } from "../../../lib/testing/currency";
import { FIGURES_MAX_AGE_MS, figuresLoadedAt } from "../../../lib/pageAge";
import { clearImportRun } from "../../../lib/importRun";
import { dropUnsavedChange, forgetPortfolio, type LeftChange } from "../../../lib/portfolioMemory";
import { addSignature } from "../cards/holdingForm";
import type { ImportRowResult } from "../../../lib/portfolioInput";
import { SESSION_NOTICES } from "../../../lib/sessionNotice";
import { CHART_AFTER_CHANGE_MS, RATE_PATIENCE_MS, RETURN_REFRESH_AGE_MS, usePortfolioData } from "../hooks/usePortfolioData";

const { PortfolioApiError } = api;
const fetchPortfolioMock = api.fetchPortfolio as jest.Mock;
const historyMock = api.fetchPortfolioHistory as jest.Mock;
const addMock = api.addHolding as jest.Mock;
const updateMock = api.updateHolding as jest.Mock;
const deleteMock = api.deleteHolding as jest.Mock;
const importMock = api.importHoldingRows as jest.Mock;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const point = (date: string): PortfolioHistoryPoint => ({ date, value: 1, priced_products: 1, held_products: 1 });
const PORTFOLIO = { id: 7, user_id: "user-1", name: "My Portfolio", created_at: "", updated_at: "" };
const holding = (id: number, change: Partial<HoldingWithProduct> = {}) =>
  ({
    id,
    product_id: 42,
    quantity: 1,
    purchase_price_usd: 10,
    purchase_date: "2026-01-15",
    products: { usd_price: 20 },
    ...change,
  }) as HoldingWithProduct;
/** What GET /api/portfolio answers. */
const payload = (...holdings: HoldingWithProduct[]) => ({ portfolio: PORTFOLIO, holdings, daily_rates: [["2026-01-15", 1.25]] });

beforeEach(() => {
  jest.clearAllMocks();
  clearImportRun("user-1");
  forgetPortfolio();
  for (const mock of [addMock, updateMock, deleteMock, importMock]) mock.mockReset();
  fetchPortfolioMock.mockResolvedValue(payload(holding(1)));
  mockRate.mockResolvedValue({ rate: 1.36, date: "2026-09-25" });
});

it("keeps the newest timeframe's history when an older request resolves last", async () => {
  const initial = deferred<PortfolioHistoryPoint[]>();
  const slow1Y = deferred<PortfolioHistoryPoint[]>();
  const fast7D = deferred<PortfolioHistoryPoint[]>();
  historyMock.mockImplementation((days: number) =>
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
  const oneYearCall = historyMock.mock.calls.find((c) => c[0] === 365)!;
  expect((oneYearCall[1] as AbortSignal).aborted).toBe(true);
});

const NEW = { product_id: 42 } as NewHoldingInput;

async function ready() {
  const view = renderHook(() => usePortfolioData());
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

/** Give every history request its own promise, resolved by the test. */
function manualHistory() {
  const requests: Array<{ days: number | "all"; signal: AbortSignal; resolve: (p: PortfolioHistoryPoint[]) => void }> = [];
  historyMock.mockImplementation((days: number | "all", signal: AbortSignal) => {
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

const save = (result: { current: ReturnType<typeof usePortfolioData> }, saved: HoldingWithProduct) => {
  addMock.mockResolvedValueOnce(saved);
  return act(async () => {
    expect(await result.current.addHolding(NEW)).toBeNull();
  });
};
const remove = (result: { current: ReturnType<typeof usePortfolioData> }, id: number) =>
  act(async () => {
    expect(await result.current.deleteHolding(id)).toBeNull();
  });

it("applies saved and deleted holdings without a refetch, for the account on screen", async () => {
  historyMock.mockResolvedValue([point("a")]);
  const { result } = await ready();
  await save(result, holding(2));
  expect(result.current.holdings.map((h) => h.id)).toEqual([2, 1]);
  updateMock.mockResolvedValue(holding(1, { quantity: 9 }));
  await act(async () => expect(await result.current.updateHolding(1, { quantity: 9 })).toBeNull());
  expect(result.current.holdings.map((h) => [h.id, h.quantity])).toEqual([[2, 1], [1, 9]]);
  await remove(result, 1);
  expect(result.current.holdings.map((h) => h.id)).toEqual([2]);
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);

  const account = { "x-pokefin-account": "user-1" };
  expect(addMock).toHaveBeenCalledWith(NEW, account);
  expect(updateMock).toHaveBeenCalledWith(1, { quantity: 9 }, account);
  expect(deleteMock).toHaveBeenCalledWith(1, account);
  expect(fetchPortfolioMock).toHaveBeenCalledWith(expect.anything(), account);
  expect(historyMock).toHaveBeenCalledWith(30, expect.anything(), account);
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
  await save(result, holding(2));
  await waitFor(() => expect(requests).toHaveLength(3), { timeout: 2 * CHART_AFTER_CHANGE_MS });
  expect(requests[2].days).toBe(30);
});

it("loads the chart once after several changes in a row", async () => {
  // Ids of its own: this tab remembers what it deleted.
  fetchPortfolioMock.mockResolvedValue(payload(...[61, 62, 63, 64].map((id) => holding(id))));
  const requests = manualHistory();
  const { result } = await ready();
  await act(async () => requests[0].resolve([point("a")]));
  jest.useFakeTimers();
  try {
    for (const id of [61, 62, 63]) {
      await remove(result, id);
      act(() => void jest.advanceTimersByTime(CHART_AFTER_CHANGE_MS - 100));
    }
    expect(requests).toHaveLength(1);
    // The old chart stays, dimmed.
    expect(result.current).toMatchObject({ historyLoading: true, history: [point("a")] });
    act(() => void jest.advanceTimersByTime(100));
    expect(requests).toHaveLength(2);
    await act(async () => requests[1].resolve([point("b")]));
    expect(result.current).toMatchObject({ historyLoading: false, history: [point("b")] });
  } finally {
    jest.useRealTimers();
  }
});

it("keeps the chosen range on screen while a changed holding loads it again", async () => {
  const requests = manualHistory();
  const { result } = await ready();
  await act(async () => requests[0].resolve([point("month")]));
  act(() => result.current.setTimeframe("1Y"));
  await act(async () => requests[1].resolve([point("year")]));
  act(() => result.current.setTimeframe("1M"));
  addMock.mockResolvedValue(holding(2));
  await act(async () => void (await result.current.addHolding(NEW)));
  expect(result.current).toMatchObject({ historyLoading: true, history: [point("month")] });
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
  [new PortfolioApiError("x", 401, "signedOut"), "Your session has expired. Please sign in again."],
  [new PortfolioApiError("x", 503), "Service temporarily unavailable. Please try again."],
  [new PortfolioApiError("Too many requests. Please wait a minute.", 429), "Too many requests. Please wait a minute."],
  [new PortfolioApiError("Check your connection.", 0, "unclear"), "Check your connection."],
  [new Error("boom"), "Failed to load portfolio"],
])("shows a fixed message for %p and recovers on refresh", async (failure, message) => {
  historyMock.mockResolvedValue([]);
  fetchPortfolioMock.mockRejectedValueOnce(failure);
  const { result } = await ready();
  expect(result.current.error).toBe(message);
  act(() => void result.current.refresh());
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.portfolio).not.toBeNull());
  expect(result.current.error).toBeNull();
});

it.each([
  [new Error("timeout"), "failed"],
  [new PortfolioApiError("x", 500), "failed"],
  [new PortfolioApiError("x", 401), "session-expired"],
  [new PortfolioApiError("x", 429), "busy"],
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
  fetchPortfolioMock.mockResolvedValue(payload(holding(1), holding(2)));
  const requests = manualHistory();
  const { result } = await ready();
  await remove(result, 1);
  act(() => result.current.setTimeframe("1Y"));
  await waitFor(() => expect(requests).toHaveLength(2), { timeout: 2 * CHART_AFTER_CHANGE_MS });
  expect(requests.map((r) => [r.days, r.signal.aborted])).toEqual([[30, true], [365, false]]);
  await act(async () => requests[1].resolve([point("year")]));
  await act(async () => requests[0].resolve([point("month")]));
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
  await act(async () => load.resolve(payload()));
  expect(logCaughtError).not.toHaveBeenCalled();
});

it("does not lose a change made while a background refresh is running", async () => {
  historyMock.mockResolvedValue([]);
  const { result } = await ready();
  const stale = deferred<unknown>();
  fetchPortfolioMock.mockReturnValueOnce(stale.promise);
  fetchPortfolioMock.mockResolvedValue(payload(holding(2), holding(1)));
  act(() => void result.current.refresh());
  await save(result, holding(2));
  // The refresh read the database before holding 2 was saved.
  await act(async () => stale.resolve(payload(holding(1))));
  expect(result.current.holdings.map((h) => h.id)).toEqual([2, 1]);
  expect(fetchPortfolioMock).toHaveBeenCalledTimes(3);
});

it("does not ask for the history of an empty portfolio", async () => {
  fetchPortfolioMock.mockResolvedValue(payload());
  const { result } = await ready();
  expect(historyMock).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ history: [], historyLoading: false, historyError: null });
});

it("keeps what is shown when a refresh fails, and says that it may be old", async () => {
  historyMock.mockResolvedValue([]);
  const { result } = await ready();
  fetchPortfolioMock.mockRejectedValueOnce(new PortfolioApiError("x", 0, "unclear"));
  await act(async () => result.current.refresh());
  expect(result.current).toMatchObject({ error: null, outdated: true, busy: false, loading: false });
  expect(result.current.holdings).toHaveLength(1);
  await act(async () => result.current.refresh());
  expect(result.current.outdated).toBe(false);
});

describe("a write that fails", () => {
  const failWith = async (failure: Error) => {
    historyMock.mockResolvedValue([]);
    const view = await ready();
    for (const mock of [addMock, updateMock, deleteMock, importMock]) mock.mockRejectedValueOnce(failure);
    return view.result;
  };

  it("tells the site when the session ended", async () => {
    const result = await failWith(new PortfolioApiError("Session expired", 401, "signedOut"));
    await act(async () => expect(await result.current.deleteHolding(1)).toBe("Session expired"));
    expect(mockAuth.sessionEnded).toHaveBeenCalledTimes(1);
    expect(result.current.holdings).toHaveLength(1);
  });

  it("tells the site when another account signed in", async () => {
    const result = await failWith(new PortfolioApiError("Other account", 409, "accountChanged"));
    await act(async () => expect(await result.current.addHolding(NEW)).toBe("Other account"));
    expect(mockAuth.accountChanged).toHaveBeenCalledTimes(1);
  });

  it("drops a holding that turned out to be deleted", async () => {
    const result = await failWith(new PortfolioApiError("Already deleted", 404, "gone"));
    await act(async () => expect(await result.current.updateHolding(1, { quantity: 2 })).toBe("Already deleted"));
    expect(result.current.holdings).toEqual([]);
  });

  it("asks the server what happened when there was no clear answer", async () => {
    const result = await failWith(new PortfolioApiError("No connection", 0, "unclear"));
    fetchPortfolioMock.mockResolvedValue(payload(holding(2), holding(1)));
    await act(async () =>
      expect(await result.current.addHolding(NEW)).toMatch(/may already be saved.* will not be added twice\. To change something, close this form and check your holdings first\.$/)
    );
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2);
    expect(result.current.holdings).toHaveLength(2);
  });

  it("logs a bug of ours and shows fixed words", async () => {
    const result = await failWith(new TypeError("secret detail"));
    await act(async () => expect(await result.current.addHolding(NEW)).toBe("Something went wrong. Please try again."));
    expect(logCaughtError).toHaveBeenCalledWith("portfolio_write_failed", expect.any(TypeError));
  });
});

describe("an import", () => {
  const rows = [{} as NewHoldingInput];
  async function ready() {
    historyMock.mockResolvedValue([]);
    const { result } = renderHook(() => usePortfolioData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    fetchPortfolioMock.mockClear();
    return result;
  }

  it("is sent for the account on screen, passes the answers on and loads the holdings again", async () => {
    const result = await ready();
    const onAnswer = jest.fn();
    const results = [{ index: 0, status: "imported" as const }];
    importMock.mockImplementation(async (_rows, _account, answer) => answer(results));
    let failure;
    await act(async () => { failure = await result.current.importHoldings(1, () => rows, onAnswer); });
    expect(failure).toBeNull();
    expect(importMock).toHaveBeenCalledWith(rows, { "x-pokefin-account": "user-1" }, expect.any(Function));
    expect(onAnswer).toHaveBeenCalledWith(results);
    // Before the import, to compare the rows with it, and after it.
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2);
  });

  it("that fails half way says why, and still loads what was saved", async () => {
    const result = await ready();
    const problem = new PortfolioApiError("Too many requests.", 429);
    importMock.mockRejectedValue(problem);
    let failure;
    await act(async () => { failure = await result.current.importHoldings(1, () => rows, jest.fn()); });
    expect(failure).toBe(problem);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["signedOut", 401, "signedOut", "Session expired"],
    ["accountChanged", 409, "accountChanged", "Other account"],
    // No answer to a question leaves nothing in doubt.
    ["unclear", 0, "refused", "We couldn't check your portfolio for rows you already have."],
    ["refused", 429, "refused", "We couldn't check your portfolio for rows you already have."],
  ] as const)("sends nothing when the holdings cannot be loaded before it: %s", async (reason, status, known, message) => {
    const result = await ready();
    fetchPortfolioMock.mockRejectedValueOnce(new PortfolioApiError(message, status, reason));
    const choose = jest.fn(() => rows);
    await act(async () => { await result.current.importHoldings(2, choose, jest.fn()); });
    expect(choose).not.toHaveBeenCalled();
    expect(importMock).not.toHaveBeenCalled();
    expect(result.current.importRun).toMatchObject({ total: 2, saved: 0, end: { problem: { reason: known, message } } });
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
    if (reason === "signedOut") expect(mockAuth.sessionEnded).toHaveBeenCalledWith("import_stopped");
    if (reason === "accountChanged") expect(mockAuth.accountChanged).toHaveBeenCalledWith(expect.stringMatching(/so your import stopped/));
  });

  it("shows what the portfolio holds by then when that keeps the rows from being sent", async () => {
    const result = await ready();
    fetchPortfolioMock.mockResolvedValue(payload(holding(1), holding(2)));
    await act(async () => { await result.current.importHoldings(1, () => "Not now.", jest.fn()); });
    expect(result.current.holdings.map(({ id }) => id).sort()).toEqual([1, 2]);
    expect(importMock).not.toHaveBeenCalled();
    expect(result.current.importRun).toMatchObject({ saved: 0, end: { problem: { reason: "refused", message: "Not now." } } });
  });

  it("that a lost session or another account stops never says that nothing was saved", async () => {
    const result = await ready();
    const stopWith = async (problem: Error) => {
      importMock.mockImplementation(async (_rows, _account, answer) => {
        answer([{ index: 0, status: "imported" }]);
        throw problem;
      });
      await act(async () => { await result.current.importHoldings(1, () => rows, jest.fn()); });
    };
    await stopWith(new PortfolioApiError("Session expired", 401, "signedOut"));
    expect(mockAuth.sessionEnded).toHaveBeenCalledWith("import_stopped");
    expect(SESSION_NOTICES.import_stopped).not.toMatch(/nothing was saved/);
    fetchPortfolioMock.mockClear();
    await stopWith(new PortfolioApiError("Other account", 409, "accountChanged"));
    // Only before it. Another load would be refused as well, and replace the notice.
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
    expect(mockAuth.accountChanged).toHaveBeenCalledWith(expect.stringMatching(/rows saved before that are in the account you started with/));
  });

  it("says that the holdings are on their way until the load after it has ended", async () => {
    fetchPortfolioMock.mockResolvedValue(payload());
    const result = await ready();
    expect(result.current.loadingImported).toBe(false);
    importMock.mockResolvedValue([]);
    const run = async () => {
      const load = Promise.withResolvers<unknown>();
      // The check before the rows are sent, and the load after them.
      fetchPortfolioMock.mockResolvedValueOnce(payload()).mockReturnValueOnce(load.promise);
      await act(async () => { await result.current.importHoldings(1, () => rows, jest.fn()); });
      expect(result.current).toMatchObject({ loading: false, loadingImported: true });
      return load;
    };
    const failed = await run();
    await act(async () => failed.reject(new PortfolioApiError("x", 0, "unclear")));
    expect(result.current).toMatchObject({ loadingImported: false, outdated: true });
    const worked = await run();
    await act(async () => worked.resolve(payload(holding(1))));
    expect(result.current).toMatchObject({ loadingImported: false, holdings: [{ id: 1 }] });
  });

  it("that ended while the page was away is not missing from the kept, empty portfolio", async () => {
    fetchPortfolioMock.mockResolvedValue(payload());
    const first = renderHook(() => usePortfolioData());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    first.unmount();
    fetchPortfolioMock.mockReturnValue(new Promise(() => {}));
    const before = renderHook(() => usePortfolioData());
    expect(before.result.current).toMatchObject({ loading: false, loadingImported: false });
    importMock.mockResolvedValue([]);
    fetchPortfolioMock.mockResolvedValueOnce(payload());
    await act(async () => { await before.result.current.importHoldings(1, () => rows, jest.fn()); });
    before.unmount();
    expect(renderHook(() => usePortfolioData()).result.current).toMatchObject({ loading: false, loadingImported: true });
  });

  it("goes on after the page is left, and is known to the next one", async () => {
    historyMock.mockResolvedValue([]);
    const first = renderHook(() => usePortfolioData());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    let answer!: (results: ImportRowResult[]) => void;
    let fail!: (problem: Error) => void;
    importMock.mockImplementation((_rows, _account, onAnswer) => {
      answer = onAnswer;
      return new Promise((_resolve, reject) => { fail = reject; });
    });
    // It is left as early as can be: while the holdings are loaded to compare the rows with them.
    const check = deferred<ReturnType<typeof payload>>();
    fetchPortfolioMock.mockReturnValueOnce(check.promise);
    const choose = jest.fn(() => [rows[0], rows[0], rows[0]]);
    act(() => void first.result.current.importHoldings(3, choose, jest.fn()));
    first.unmount();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    await act(async () => check.resolve(payload(holding(1), holding(2))));
    expect(choose).toHaveBeenCalledWith([holding(1), holding(2)]);
    expect(importMock).toHaveBeenCalledTimes(1);
    const { result } = renderHook(() => usePortfolioData());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.importRun).toMatchObject({ total: 3, saved: 0, failed: 0, end: null });
    act(() => answer([{ index: 0, status: "imported" }, { index: 1, status: "error", error: "No" }]));
    expect(result.current.importRun).toMatchObject({ saved: 1, failed: 1, end: null });
    fetchPortfolioMock.mockClear();
    const problem = new PortfolioApiError("Too many requests.", 429);
    await act(async () => fail(problem));
    expect(result.current.importRun).toMatchObject({ saved: 1, failed: 1, end: { problem } });
    // What the first page loaded came before the last rows.
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
    act(() => clearImportRun("user-1"));
    expect(result.current.importRun).toBeNull();
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
  });

  it("is nobody else's business", async () => {
    const result = await ready();
    importMock.mockResolvedValue([]);
    await act(async () => { await result.current.importHoldings(1, () => rows, jest.fn()); });
    expect(result.current.importRun).not.toBeNull();
    mockAuth.user = { id: "user-2" };
    try {
      const other = renderHook(() => usePortfolioData());
      await waitFor(() => expect(other.result.current.loading).toBe(false));
      expect(other.result.current.importRun).toBeNull();
    } finally {
      mockAuth.user = { id: "user-1" };
    }
  });
});

it("computes the summary in the currency on screen, with the rates of the answer", async () => {
  historyMock.mockResolvedValue([]);
  const { result } = renderHook(() => usePortfolioData(), { wrapper: currencyWrapper("CAD", 1.5) });
  await waitFor(() => expect(result.current.loading).toBe(false));
  // One bought at US$10 on a day with 1.25, worth US$20 now at 1.5.
  expect(result.current.summary).toMatchObject({ currency: "CAD", total_cost_basis: 12.5, total_current_value: 30 });
});

describe("coming back to the page", () => {
  const BY_GAIN = { by: "gain_loss_percent", direction: "asc" } as const;
  afterEach(() => { mockAuth.user = { id: "user-1" }; });

  /** A visit with a range and an order of its own. */
  async function visit() {
    historyMock.mockResolvedValue([point("old")]);
    const { result, unmount } = await ready();
    await act(async () => result.current.setTimeframe("3M"));
    act(() => result.current.setSort(BY_GAIN));
    unmount();
  }

  it("shows the last visit at once, in its range and order, while the portfolio loads again", async () => {
    await visit();
    const load = deferred<unknown>();
    fetchPortfolioMock.mockReturnValueOnce(load.promise);
    const requests = manualHistory();
    const seen: unknown[] = [];
    const { result } = renderHook(() => {
      const state = usePortfolioData();
      seen.push([state.loading, state.historyLoading, state.holdings.length, state.history.length, state.timeframe, state.sort]);
      return state;
    });
    expect(seen[0]).toEqual([false, false, 1, 1, "3M", BY_GAIN]);
    expect(requests).toEqual([]);

    await act(async () => load.resolve(payload(holding(1), holding(2))));
    expect(result.current.holdings).toHaveLength(2);
    expect(requests.map(({ days }) => days)).toEqual([90]);
    expect(result.current).toMatchObject({ historyLoading: false, history: [point("old")] });
    await act(async () => requests[0].resolve([point("new")]));
    expect(result.current.history).toEqual([point("new")]);
    expect(seen.some((state) => (state as boolean[])[0] || (state as boolean[])[1])).toBe(false);
  });

  it("keeps what was changed there", async () => {
    historyMock.mockResolvedValue([]);
    const first = await ready();
    await save(first.result, holding(2));
    await remove(first.result, 1);
    first.unmount();
    fetchPortfolioMock.mockReturnValueOnce(new Promise(() => {}));
    expect(renderHook(() => usePortfolioData()).result.current.holdings.map(({ id }) => id)).toEqual([2]);
  });

  it("says that the page may be out of date when the load fails", async () => {
    await visit();
    fetchPortfolioMock.mockRejectedValueOnce(new PortfolioApiError("x", 0, "unclear"));
    const { result } = renderHook(() => usePortfolioData());
    await waitFor(() => expect(result.current.outdated).toBe(true));
    expect(result.current).toMatchObject({ error: null, loading: false, holdings: [{ id: 1 }] });
  });

  it("never shows it to another account, nor after signing out", async () => {
    await visit();
    fetchPortfolioMock.mockReturnValue(new Promise(() => {}));
    const start = { loading: true, holdings: [], history: [], timeframe: "1M", sort: { by: "purchase_date", direction: "desc" } };
    mockAuth.user = { id: "user-2" };
    const other = renderHook(() => usePortfolioData());
    expect(other.result.current).toMatchObject(start);
    other.unmount();
    mockAuth.user = { id: "user-1" };
    forgetPortfolio();
    expect(renderHook(() => usePortfolioData()).result.current).toMatchObject(start);
  });
});

describe("coming back to the tab", () => {
  const start = Date.now();
  let now: jest.SpyInstance;
  beforeEach(() => { now = jest.spyOn(Date, "now").mockReturnValue(start); });
  afterEach(() => now.mockRestore());
  const comeBack = (after: number, event = "focus") => {
    now.mockReturnValue(start + after);
    return act(async () => void window.dispatchEvent(new Event(event)));
  };

  it("loads the portfolio again after a few minutes, without a spinner or a dimmed chart", async () => {
    const requests = manualHistory();
    const { result } = await ready();
    await act(async () => requests[0].resolve([point("a")]));
    await comeBack(RETURN_REFRESH_AGE_MS - 1);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);

    const load = deferred<unknown>();
    fetchPortfolioMock.mockReturnValueOnce(load.promise);
    await comeBack(RETURN_REFRESH_AGE_MS);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2); // once, whatever the browser reports
    // Both would renew an old session.
    expect(mockAuth.refreshSession.mock.invocationCallOrder[0]).toBeLessThan(fetchPortfolioMock.mock.invocationCallOrder[1]);
    expect(result.current).toMatchObject({ loading: false, refreshing: false, historyLoading: false });
    await act(async () => load.resolve(payload(holding(1), holding(2))));
    expect(result.current.holdings).toHaveLength(2);
    expect(result.current).toMatchObject({ historyLoading: false, history: [point("a")] });
    await act(async () => requests[1].resolve([point("b")]));
    expect(result.current.history).toEqual([point("b")]);
    // What the visitor asks for shows that it loads.
    act(() => result.current.setTimeframe("7D"));
    expect(result.current.historyLoading).toBe(true);
  });

  it("keeps the chart of the chosen range, not of the one that was loaded last", async () => {
    const requests = manualHistory();
    const { result } = await ready();
    await act(async () => requests[0].resolve([point("month")]));
    act(() => result.current.setTimeframe("1Y"));
    await act(async () => requests[1].resolve([point("year")]));
    act(() => result.current.setTimeframe("1M"));
    fetchPortfolioMock.mockResolvedValueOnce(payload(holding(1)));
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect(requests.map(({ days }) => days)).toEqual([30, 365, 30]);
    expect(result.current).toMatchObject({ historyLoading: false, history: [point("month")] });
    await act(async () => requests[2].resolve([point("new month")]));
    expect(result.current.history).toEqual([point("new month")]);
    // The year was loaded for the old holdings, so it is asked for again.
    act(() => result.current.setTimeframe("1Y"));
    expect(result.current).toMatchObject({ historyLoading: true, history: [point("new month")] });
    expect(requests).toHaveLength(4);
  });

  it("shows that the chart loads when the visitor tries again after a failure", async () => {
    historyMock.mockResolvedValueOnce([point("month")]);
    const { result } = await ready();
    historyMock.mockRejectedValueOnce(new PortfolioApiError("x", 0, "unclear"));
    fetchPortfolioMock.mockResolvedValueOnce(payload(holding(1)));
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect(result.current).toMatchObject({ historyError: "failed", history: [] });
    manualHistory();
    act(() => result.current.retryHistory());
    expect(result.current).toMatchObject({ historyLoading: true, historyError: null });
  });

  it("says when that fails, and does not try on every focus", async () => {
    historyMock.mockResolvedValue([]);
    const { result } = await ready();
    fetchPortfolioMock.mockRejectedValue(new PortfolioApiError("x", 0, "unclear"));
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect(result.current).toMatchObject({ outdated: true, error: null });
    await comeBack(RETURN_REFRESH_AGE_MS + 1_000);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2);
    fetchPortfolioMock.mockResolvedValue(payload(holding(1)));
    await comeBack(RETURN_REFRESH_AGE_MS + 60_000, "online");
    expect(result.current.outdated).toBe(false);
  });

  it("does not wait minutes when the prices were missing", async () => {
    historyMock.mockResolvedValue([]);
    const unpriced = { usd_price: null, price_unavailable: true } as HoldingWithProduct["products"];
    fetchPortfolioMock.mockResolvedValueOnce(payload(holding(1, { products: unpriced })));
    const { result } = await ready();
    expect(result.current.summary.unavailable_prices_count).toBe(1);
    await comeBack(1_000);
    expect(result.current.summary.unavailable_prices_count).toBe(0);
  });

  it("brings the exchange rate with the prices, never one without the other", async () => {
    historyMock.mockResolvedValue([]);
    const totals: Array<number | null> = [];
    const { result } = renderHook(() => {
      const page = usePortfolioData();
      if (page.portfolio) totals.push(page.summary.total_current_value);
      return page;
    }, { wrapper: currencyWrapper("CAD", 1.5) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockRate).not.toHaveBeenCalled(); // The page came with one.
    const dearer = { usd_price: 40 } as HoldingWithProduct["products"];
    fetchPortfolioMock.mockResolvedValue(payload(holding(1, { products: dearer })));
    mockRate.mockResolvedValue({ rate: 1.6, date: "2026-12-28" });
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect([...new Set(totals)]).toEqual([30, 64]);
  });

  it("brings the rate as well for a visitor who comes from a page that was open for hours", async () => {
    historyMock.mockResolvedValue([]);
    mockRate.mockResolvedValue({ rate: 1.6, date: "2026-12-28" });
    const now = jest.spyOn(Date, "now").mockReturnValue(figuresLoadedAt() + FIGURES_MAX_AGE_MS);
    try {
      const totals: Array<number | null> = [];
      renderHook(() => {
        const page = usePortfolioData();
        if (page.portfolio) totals.push(page.summary.total_current_value);
      }, { wrapper: currencyWrapper("CAD", 1.5) });
      await waitFor(() => expect(totals).not.toHaveLength(0));
      expect([...new Set(totals)]).toEqual([32]);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    ["the page opens", async () => {}],
    ["the visitor tries again after a failure", async (result: { current: ReturnType<typeof usePortfolioData> }) => {
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(result.current.error).not.toBeNull();
      act(() => result.current.refresh());
    }],
  ])("shows the holdings without a slow rate when %s, and takes the rate when it comes", async (when, start) => {
    jest.useFakeTimers({ now: figuresLoadedAt() + FIGURES_MAX_AGE_MS });
    try {
      historyMock.mockResolvedValue([]);
      const slow = deferred<{ rate: number; date: string }>();
      mockRate.mockReturnValue(slow.promise);
      if (when !== "the page opens") fetchPortfolioMock.mockRejectedValueOnce(new Error("down"));
      const { result } = renderHook(() => usePortfolioData(), { wrapper: currencyWrapper("CAD", 1.5) });
      await start(result);
      await act(() => jest.advanceTimersByTimeAsync(RATE_PATIENCE_MS - 1));
      expect(result.current.loading).toBe(true);
      await act(() => jest.advanceTimersByTimeAsync(1));
      expect(result.current).toMatchObject({ loading: false, error: null, summary: { total_current_value: 30 } });
      await act(async () => slow.resolve({ rate: 1.6, date: "2026-12-28" }));
      expect(result.current.summary.total_current_value).toBe(32);
      // It is complete now: coming back at once loads nothing more.
      const loads = fetchPortfolioMock.mock.calls.length;
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(fetchPortfolioMock).toHaveBeenCalledTimes(loads);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(["on the page", "while the page was away"])("shows what an import saved %s without a slow rate", async (where) => {
    jest.useFakeTimers({ now: figuresLoadedAt() + FIGURES_MAX_AGE_MS });
    const open = () => renderHook(() => usePortfolioData(), { wrapper: currencyWrapper("CAD", 1.5) });
    try {
      historyMock.mockResolvedValue([]);
      mockRate.mockResolvedValue({ rate: 1.5, date: "2026-12-27" });
      const page = open();
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(page.result.current.summary.total_current_value).toBe(30);
      const slow = deferred<{ rate: number; date: string }>();
      mockRate.mockReturnValue(slow.promise);
      // The return to the tab starts a load that nobody waits for.
      jest.setSystemTime(Date.now() + RETURN_REFRESH_AGE_MS);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(mockRate).toHaveBeenCalledTimes(2);
      if (where !== "on the page") page.unmount();
      // The check before the rows are sent, and the load after them.
      fetchPortfolioMock.mockResolvedValueOnce(payload(holding(1))).mockResolvedValue(payload(holding(1), holding(2)));
      importMock.mockResolvedValue([]);
      await act(async () => {
        await page.result.current.importHoldings(1, () => [{ product_id: 42 } as NewHoldingInput], jest.fn());
      });
      const { result } = where === "on the page" ? page : open();
      expect(result.current).toMatchObject({ loadingImported: true, summary: { total_current_value: 30 } });
      await act(() => jest.advanceTimersByTimeAsync(RATE_PATIENCE_MS));
      expect(result.current).toMatchObject({ loadingImported: false, summary: { total_current_value: 60 } });
      await act(async () => slow.resolve({ rate: 1.6, date: "2026-12-28" }));
      expect(result.current.summary.total_current_value).toBe(64);
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not wait minutes when only the rate was missing, and shows the prices", async () => {
    historyMock.mockResolvedValue([]);
    const { result } = await ready();
    fetchPortfolioMock.mockResolvedValue(payload(holding(1), holding(2)));
    mockRate.mockResolvedValueOnce(null);
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect(result.current).toMatchObject({ outdated: false, holdings: [{ id: 1 }, { id: 2 }] });
    await comeBack(RETURN_REFRESH_AGE_MS + 31_000);
    expect(mockRate).toHaveBeenCalledTimes(2);
  });

  it("stops when the session turns out to have ended", async () => {
    historyMock.mockResolvedValue([]);
    const { unmount } = await ready();
    mockAuth.refreshSession.mockImplementationOnce(async () => { unmount(); return true; });
    await comeBack(RETURN_REFRESH_AGE_MS);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
  });
});

describe("a page that just stays on screen", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });
  const wait = async (minutes: number) => {
    await act(() => jest.advanceTimersByTimeAsync(0));
    // One by one: React draws only at the end of each act().
    for (let i = 0; i < minutes; i += 1) await act(() => jest.advanceTimersByTimeAsync(60_000));
  };

  it("loads the portfolio again once an hour, without a spinner", async () => {
    historyMock.mockResolvedValue([point("a")]);
    const { result } = renderHook(() => usePortfolioData());
    await wait(0);
    await wait(59);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
    const load = deferred<unknown>();
    fetchPortfolioMock.mockReturnValueOnce(load.promise);
    await wait(1);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ loading: false, refreshing: false, historyLoading: false });
    await act(async () => load.resolve(payload(holding(1), holding(2))));
    expect(result.current.holdings).toHaveLength(2);
    // The chart belongs to the holdings, so it is new as well.
    expect(historyMock).toHaveBeenCalledTimes(2);
    await wait(5 * 60);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(7);
    expect(mockRate).toHaveBeenCalledTimes(6);
  });

  it("does not ask for a page that nobody sees, and not every minute after a failure", async () => {
    historyMock.mockResolvedValue([]);
    renderHook(() => usePortfolioData());
    await wait(0);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await wait(5 * 60);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fetchPortfolioMock.mockRejectedValue(new PortfolioApiError("x", 503));
    await wait(10);
    expect(fetchPortfolioMock).toHaveBeenCalledTimes(3);
  });
});

describe("a save that outlives its page", () => {
  const isGone = { kind: "edit", holding: holding(1) } as LeftChange;
  /** Starts a save, leaves the page, and gives the answer when the test says so. */
  async function leaveDuring(start: (page: ReturnType<typeof usePortfolioData>) => unknown, mock: jest.Mock) {
    historyMock.mockResolvedValue([]);
    const { result, unmount } = await ready();
    let answer!: (value: unknown) => void;
    let fail!: (reason: Error) => void;
    mock.mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; fail = reject; }));
    act(() => void start(result.current));
    unmount();
    return {
      answer: (value?: unknown) => act(async () => answer(value)),
      fail: (reason: Error) => act(async () => fail(reason)),
    };
  }
  const ids = (page: { current: ReturnType<typeof usePortfolioData> }) => page.current.holdings.map(({ id, quantity }) => [id, quantity]);

  it.each<[string, (page: ReturnType<typeof usePortfolioData>) => unknown, jest.Mock, unknown, unknown]>([
    ["added", (page) => page.addHolding(NEW), addMock, holding(2), [[2, 1], [1, 1]]],
    ["changed", (page) => page.updateHolding(1, { quantity: 9 }), updateMock, holding(1, { quantity: 9 }), [[1, 9]]],
    ["deleted", (page) => page.deleteHolding(1), deleteMock, undefined, []],
  ])("is on the page opened in the meantime: %s", async (_what, start, mock, saved, shown) => {
    const save = await leaveDuring(start, mock);
    // Read before the save was committed.
    const { result, unmount } = await ready();
    await save.answer(saved);
    expect(ids(result)).toEqual(shown);
    expect(mock).toHaveBeenCalledTimes(1);
    // And on the next one from the start.
    unmount();
    fetchPortfolioMock.mockReturnValueOnce(new Promise(() => {}));
    expect(ids(renderHook(() => usePortfolioData()).result)).toEqual(shown);
  });

  it("starts the load of that page again, which may have read the holdings too early", async () => {
    const save = await leaveDuring((page) => page.addHolding(NEW), addMock);
    const stale = deferred<unknown>();
    fetchPortfolioMock.mockReturnValueOnce(stale.promise);
    const { result } = renderHook(() => usePortfolioData());
    await act(async () => {});
    fetchPortfolioMock.mockResolvedValue(payload(holding(2), holding(1)));
    await save.answer(holding(2));
    await act(async () => stale.resolve(payload(holding(1))));
    expect(ids(result)).toEqual([[2, 1], [1, 1]]);
  });

  it("does not bring back a holding that was seen and deleted before the answer to its add", async () => {
    const save = await leaveDuring((page) => page.addHolding(NEW), addMock);
    fetchPortfolioMock.mockResolvedValue(payload(holding(31), holding(1)));
    const { result, unmount } = await ready();
    await remove(result, 31);
    await save.answer(holding(31));
    expect(ids(result)).toEqual([[1, 1]]);
    unmount();
    fetchPortfolioMock.mockReturnValueOnce(new Promise(() => {}));
    expect(ids(renderHook(() => usePortfolioData()).result)).toEqual([[1, 1]]);
  });

  it("is in the portfolio when the visitor comes back after the answer", async () => {
    const save = await leaveDuring((page) => page.addHolding(NEW), addMock);
    await save.answer(holding(2));
    fetchPortfolioMock.mockReturnValueOnce(new Promise(() => {}));
    expect(ids(renderHook(() => usePortfolioData()).result)).toEqual([[2, 1], [1, 1]]);
  });

  it("makes that page load again when the answer was lost, and says what is unclear", async () => {
    const left: LeftChange = { ...isGone };
    const save = await leaveDuring((page) => page.updateHolding(1, { quantity: 9 }, () => left), updateMock);
    const { result } = await ready();
    fetchPortfolioMock.mockResolvedValue(payload(holding(1, { quantity: 9 })));
    await save.fail(new PortfolioApiError("No connection", 0, "unclear"));
    expect(ids(result)).toEqual([[1, 9]]);
    expect(result.current.unsaved).toEqual([
      { ...left, id: expect.any(Number), userId: "user-1", message: "No connection", reason: "unclear" },
    ]);
    act(() => dropUnsavedChange(result.current.unsaved[0].id));
    expect(result.current.unsaved).toEqual([]);
  });

  it("keeps the words of the dialog for an add, and nothing while the dialog is there or the save worked", async () => {
    historyMock.mockResolvedValue([]);
    const { result } = await ready();
    const lost = new PortfolioApiError("No connection", 0, "unclear");
    addMock.mockRejectedValueOnce(lost).mockResolvedValueOnce(holding(2)).mockRejectedValueOnce(lost);
    await act(async () => void (await result.current.addHolding(NEW, () => null)));
    await act(async () => void (await result.current.addHolding(NEW, () => isGone)));
    expect(result.current.unsaved).toEqual([]);
    await act(async () => void (await result.current.addHolding(NEW, () => isGone)));
    expect(result.current.unsaved).toMatchObject([{ message: expect.stringMatching(/will not be added twice/) }]);
  });

  it("no longer says so once the same change was made again, but keeps the others", async () => {
    historyMock.mockResolvedValue([]);
    fetchPortfolioMock.mockResolvedValue(payload(holding(1), holding(2)));
    const { result } = await ready();
    const refused = new PortfolioApiError("Too many requests.", 429);
    const attempt = (input: typeof NEW, key: string) => ({ kind: "add", attempt: { signature: addSignature(input), key } }) as LeftChange;
    const edited = (id: number, updates: UpdateHolding) => ({ kind: "edit", holding: holding(id), updates }) as LeftChange;
    const other = { ...NEW, quantity: 8 };
    addMock.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockResolvedValueOnce(holding(3));
    updateMock.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockResolvedValueOnce(holding(1, { quantity: 9 }));
    deleteMock.mockRejectedValueOnce(refused);
    await act(async () => {
      const { addHolding, updateHolding, deleteHolding } = result.current;
      await addHolding({ ...NEW, client_idempotency_key: "a" }, () => attempt(NEW, "a"));
      await addHolding({ ...other, client_idempotency_key: "b" }, () => attempt(other, "b"));
      await updateHolding(1, { quantity: 9 }, () => edited(1, { quantity: 9 }));
      await updateHolding(2, { quantity: 9 }, () => edited(2, { quantity: 9 }));
      await deleteHolding(1, () => ({ kind: "delete", holding: holding(1) }));
    });
    expect(result.current.unsaved).toHaveLength(5);
    await act(async () => void (await result.current.addHolding({ ...NEW, client_idempotency_key: "c" })));
    await act(async () => void (await result.current.updateHolding(1, { quantity: 9 })));
    expect(result.current.unsaved).toMatchObject([
      { attempt: { key: "b" } },
      { kind: "edit", holding: { id: 2 } },
      { kind: "delete", holding: { id: 1 } },
    ]);
  });

  it.each<[string, UpdateHolding, UpdateHolding, number]>([
    ["another field", { quantity: 9 }, { notes: "Gift" }, 1],
    ["a part of it", { quantity: 9, notes: "Gift" }, { quantity: 9 }, 1],
    ["all of it and more", { quantity: 9 }, { quantity: 8, notes: "Gift" }, 0],
    [
      "the price in the other currency",
      { purchase_currency: "CAD", purchase_price_native: 9 },
      { purchase_currency: "USD", purchase_price_usd: 7 },
      0,
    ],
  ])("keeps an edit that failed until a later one has replaced it: %s", async (_what, failed, later, left) => {
    historyMock.mockResolvedValue([]);
    const { result } = await ready();
    updateMock.mockRejectedValueOnce(new PortfolioApiError("Too many requests.", 429)).mockResolvedValueOnce(holding(1));
    const edit = { ...isGone, updates: failed } as LeftChange;
    await act(async () => void (await result.current.updateHolding(1, failed, () => edit)));
    await act(async () => void (await result.current.updateHolding(1, later)));
    expect(result.current.unsaved).toHaveLength(left);
  });

  it("still says so when an earlier save of that holding is answered later", async () => {
    historyMock.mockResolvedValue([]);
    const { result } = await ready();
    const slow = deferred<HoldingWithProduct>();
    updateMock.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new PortfolioApiError("Too many requests.", 429));
    act(() => void result.current.updateHolding(1, { quantity: 8 }));
    await act(async () => void (await result.current.updateHolding(1, { quantity: 9 }, () => isGone)));
    await act(async () => slow.resolve(holding(1, { quantity: 8 })));
    expect(result.current.unsaved).toHaveLength(1);
  });

  describe("when two saves run at the same time", () => {
    const lost = new PortfolioApiError("No connection", 0, "unclear");
    type Page = ReturnType<typeof usePortfolioData>;
    /** Both are sent, in this order, and end in the other one. */
    async function overlapping(mock: jest.Mock, first: (page: Page) => unknown, second: (page: Page) => unknown) {
      historyMock.mockResolvedValue([]);
      const { result } = await ready();
      const ends: Array<{ answer: (value: unknown) => void; fail: (reason: Error) => void }> = [];
      mock.mockImplementation(() => new Promise((answer, fail) => ends.push({ answer, fail })));
      act(() => {
        first(result.current);
        second(result.current);
      });
      return { result, ends };
    }
    const add = (key: string, quantity = 1) => (page: Page) => {
      const input = { ...NEW, quantity, client_idempotency_key: key };
      const left = { kind: "add", attempt: { signature: addSignature(input), key } } as LeftChange;
      return page.addHolding(input, () => left);
    };
    const edit = (updates: UpdateHolding) => (page: Page) =>
      page.updateHolding(1, updates, () => ({ ...isGone, updates }) as LeftChange);

    // The notice would say that saving it again cannot add it twice. It would: the keys differ.
    it.each<[string, [number, number], number, number]>([
      ["the first one failed after the second", [1, 0], 1, 0],
      ["the second one failed after the first", [0, 1], 1, 0],
      ["another holding was added", [1, 0], 2, 1],
    ])("does not offer to add a holding again that is in the list: %s", async (_what, [worked, failed], quantity, left) => {
      const { result, ends } = await overlapping(addMock, add("a"), add("b", quantity));
      await act(async () => ends[worked].answer(holding(2)));
      await act(async () => ends[failed].fail(lost));
      expect(result.current.unsaved).toHaveLength(left);
    });

    it("takes the offer back when the other one works after all", async () => {
      const { result, ends } = await overlapping(addMock, add("a"), add("b"));
      await act(async () => ends[1].fail(lost));
      expect(result.current.unsaved).toHaveLength(1);
      await act(async () => ends[0].answer(holding(2)));
      expect(result.current.unsaved).toEqual([]);
    });

    it("does not take what the account before saved for a save of this one", async () => {
      const { result, ends } = await overlapping(addMock, add("a"), () => {});
      forgetPortfolio(); // another account signs in
      act(() => void add("b")(result.current));
      await act(async () => ends[1].fail(lost));
      await act(async () => ends[0].answer(holding(2)));
      expect(result.current.unsaved).toHaveLength(1);
    });

    it.each<[string, UpdateHolding, UpdateHolding, [number, number], number]>([
      ["a newer edit replaced it", { quantity: 33 }, { quantity: 13 }, [1, 0], 0],
      ["a newer edit of something else worked", { quantity: 33 }, { notes: "Gift" }, [1, 0], 1],
      ["only an older edit worked", { quantity: 33 }, { quantity: 13 }, [0, 1], 1],
    ])("says that an edit was not saved only while that matters: %s", async (_what, first, second, [worked, failed], left) => {
      const { result, ends } = await overlapping(updateMock, edit(first), edit(second));
      await act(async () => ends[worked].answer(holding(1)));
      await act(async () => ends[failed].fail(lost));
      expect(result.current.unsaved).toHaveLength(left);
    });

    it.each([
      ["this tab", true, 0],
      ["another one", false, 1],
    ])("says that an edited holding is gone only when it was not deleted here: %s", async (_who, isHere, left) => {
      // Ids that no other test here deletes: this tab remembers what it deleted.
      const id = isHere ? 901 : 902;
      fetchPortfolioMock.mockResolvedValue(payload(holding(id)));
      historyMock.mockResolvedValue([]);
      const { result } = await ready();
      let fail!: (reason: Error) => void;
      updateMock.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
      act(() => void result.current.updateHolding(id, { quantity: 9 }, () => isGone));
      if (isHere) await remove(result, id);
      await act(async () => fail(new PortfolioApiError("Already deleted.", 404, "gone")));
      expect(result.current.unsaved).toHaveLength(left);
    });
  });

  it("tells nobody else, and nothing after a sign-out", async () => {
    const refused = new PortfolioApiError("Too many requests.", 429);
    const start = (page: ReturnType<typeof usePortfolioData>) => page.addHolding(NEW, () => isGone);
    await (await leaveDuring(start, addMock)).fail(refused);
    mockAuth.user = { id: "user-2" };
    try {
      const other = await ready();
      expect(other.result.current.unsaved).toEqual([]);
      other.unmount();
    } finally {
      mockAuth.user = { id: "user-1" };
    }
    forgetPortfolio();
    // Signs out while it is still being saved, and in again.
    const save = await leaveDuring(start, addMock);
    forgetPortfolio();
    await save.fail(refused);
    const { result } = await ready();
    expect(result.current.unsaved).toEqual([]);
  });
});

it("keeps the newer of two answers that arrive in the wrong order, and does not bring back a deleted holding", async () => {
  historyMock.mockResolvedValue([]);
  const { result } = await ready();
  const first = deferred<HoldingWithProduct>();
  const late = deferred<HoldingWithProduct>();
  const at = (second: number, quantity: number) => holding(1, { quantity, updated_at: `2026-09-25T10:00:0${second}.1+00:00` });
  updateMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(at(2, 50)).mockReturnValueOnce(late.promise);
  act(() => void result.current.updateHolding(1, { quantity: 40 }));
  await act(async () => void (await result.current.updateHolding(1, { quantity: 50 })));
  await act(async () => first.resolve(at(1, 40)));
  expect(result.current.holdings).toMatchObject([{ quantity: 50 }]);
  act(() => void result.current.updateHolding(1, { quantity: 60 }));
  await remove(result, 1);
  await act(async () => late.resolve(at(3, 60)));
  expect(result.current.holdings).toEqual([]);
});
