import { act, renderHook, waitFor } from "@testing-library/react";

const mockFetchRate = jest.fn();
const mockLogCaughtError = jest.fn();
jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: (...a: unknown[]) => mockFetchRate(...a),
}));
jest.mock("../../../lib/logger", () => ({
  logCaughtError: (...a: unknown[]) => mockLogCaughtError(...a),
}));

import { useCurrencyConversion } from "../hooks/useCurrencyConversion";

beforeEach(() => jest.clearAllMocks());

describe("useCurrencyConversion", () => {
  it("uses the server's rate at once and never fetches", () => {
    const { result } = renderHook(() => useCurrencyConversion(1.4));
    expect(result.current.exchangeRate).toBe(1.4);
    expect(result.current.exchangeRateLoading).toBe(false);
    expect(mockFetchRate).not.toHaveBeenCalled();
  });

  it("starts from the default rate and switches to the fetched one", async () => {
    let resolve!: (value: { rate: number; date: null }) => void;
    mockFetchRate.mockReturnValue(new Promise((r) => { resolve = r; }));
    const { result } = renderHook(() => useCurrencyConversion());
    expect(result.current.exchangeRate).toBe(1.36);
    expect(result.current.exchangeRateLoading).toBe(true);

    await act(async () => resolve({ rate: 1.5, date: null }));
    expect(result.current.exchangeRate).toBe(1.5);
    expect(result.current.exchangeRateLoading).toBe(false);
  });

  it("keeps the default rate and logs when the fetch fails", async () => {
    const failure = new Error("offline");
    mockFetchRate.mockRejectedValue(failure);
    const { result } = renderHook(() => useCurrencyConversion());
    await waitFor(() => expect(result.current.exchangeRateLoading).toBe(false));
    expect(result.current.exchangeRate).toBe(1.36);
    expect(mockLogCaughtError).toHaveBeenCalledWith("exchange_rate_load_failed", failure);
  });

  it("follows a new server rate", () => {
    const { result, rerender } = renderHook(({ rate }) => useCurrencyConversion(rate), {
      initialProps: { rate: 1.4 },
    });
    rerender({ rate: 1.45 });
    expect(result.current.exchangeRate).toBe(1.45);
  });

  it("converts to CAD by default and not at all in USD", () => {
    const { result } = renderHook(() => useCurrencyConversion(1.4));
    expect(result.current.convertPrice(10)).toBeCloseTo(14);
    expect(result.current.formatPrice(10)).toBe("C$14.00");
    act(() => result.current.setSelectedCurrency("USD"));
    expect(result.current.convertPrice(10)).toBe(10);
    expect(result.current.formatPrice(null)).toBe("--");
  });
});
