import { act, fireEvent, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import Price from "../../components/Price";
import CurrencySelector from "../../components/ProductPrices/controls/CurrencySelector";
import {
  CURRENCY_STORAGE_KEY,
  CurrencyProvider,
  RATE_RETRY_MS,
  resetCurrencyPreferenceForTests,
  useCurrency,
} from "../CurrencyContext";

const mockFetchRate = jest.fn();
jest.mock("../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: () => mockFetchRate(),
}));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));

const RATE = { rate: 1.4, date: "2026-09-25" };
const NOTICE = /could not get the exchange rate/;

function page(initialRate: typeof RATE | null = RATE) {
  return (
    <CurrencyProvider initialRate={initialRate}>
      <CurrencySelector />
      <p data-testid="price">
        <Price usd={100} />
      </p>
      <p data-testid="listing">
        <Price usd={100} showUsd />
      </p>
    </CurrencyProvider>
  );
}

const price = () => screen.getByTestId("price").textContent;
const choose = (name: "USD" | "CAD") =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
const settle = () => act(async () => {});

beforeEach(() => {
  window.localStorage.clear();
  resetCurrencyPreferenceForTests();
  mockFetchRate.mockReset().mockResolvedValue(null);
});

it("opens in CAD, with the rate and its date, and asks the browser for nothing", () => {
  render(page());
  expect(price()).toBe("C$140.00");
  expect(screen.getByTestId("listing")).toHaveTextContent("C$140.00 (US$100.00)");
  expect(screen.getByText("1 USD = 1.4000 CAD")).toBeInTheDocument();
  expect(screen.getByText("(Sep 25, 2026)")).toBeInTheDocument();
  expect(mockFetchRate).not.toHaveBeenCalled();
});

it("remembers the choice for every later page", () => {
  const { unmount } = render(page());
  choose("USD");
  expect(price()).toBe("US$100.00");
  expect(screen.getByTestId("listing")).toHaveTextContent(/^US\$100\.00$/);
  expect(window.localStorage.getItem(CURRENCY_STORAGE_KEY)).toBe("USD");
  unmount();

  resetCurrencyPreferenceForTests(); // A new page load.
  render(page());
  expect(price()).toBe("US$100.00");
  expect(screen.getByRole("button", { name: /USD/ })).toHaveAttribute("aria-pressed", "true");
});

it("follows a choice made in another tab", () => {
  render(page());
  act(() => {
    window.localStorage.setItem(CURRENCY_STORAGE_KEY, "USD");
    window.dispatchEvent(
      new StorageEvent("storage", { key: CURRENCY_STORAGE_KEY, newValue: "USD" })
    );
  });
  expect(price()).toBe("US$100.00");
});

it("ignores a stored value it does not know", () => {
  window.localStorage.setItem(CURRENCY_STORAGE_KEY, "EUR");
  render(page());
  expect(price()).toBe("C$140.00");
});

it("keeps the choice for the tab when storage is blocked", () => {
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  const get = jest.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  const set = jest.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  try {
    render(page());
    expect(price()).toBe("C$140.00");
    choose("USD");
    expect(price()).toBe("US$100.00");
  } finally {
    get.mockRestore();
    set.mockRestore();
  }
});

describe("a page that comes back from the browser's memory", () => {
  const comeBack = () =>
    act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));

  it("takes over the currency that was chosen meanwhile", () => {
    render(page());
    choose("CAD");
    window.localStorage.setItem(CURRENCY_STORAGE_KEY, "USD");
    comeBack();
    expect(price()).toBe("US$100.00");
  });

  it("keeps the visitor's choice when the browser stores nothing", () => {
    const get = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      render(page());
      choose("USD");
      comeBack();
      expect(price()).toBe("US$100.00");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });
});

it("hydrates the shared CAD page for a USD visitor without an error, then switches", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.innerHTML = renderToString(page());
  expect(container).toHaveTextContent("C$140.00");
  window.localStorage.setItem(CURRENCY_STORAGE_KEY, "USD");

  const onRecoverableError = jest.fn();
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  const root = await act(async () => hydrateRoot(container, page(), { onRecoverableError }));
  expect(price()).toBe("US$100.00");
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
  await act(async () => root.unmount());
  container.remove();
});

it("never changes the rate by itself in a tab that stays open: only together with newer prices", async () => {
  jest.useFakeTimers();
  try {
    mockFetchRate.mockResolvedValue({ rate: 1.5, date: "2026-09-26" });
    let take!: ReturnType<typeof useCurrency>["takeExchangeRate"];
    const Newer = () => {
      take = useCurrency().takeExchangeRate;
      return null;
    };
    const site = (rate = RATE) => <CurrencyProvider initialRate={rate}><CurrencySelector /><Price usd={100} /><Newer /></CurrencyProvider>;
    const { rerender } = render(site());
    await act(async () => jest.advanceTimersByTime(3 * 24 * 60 * 60_000));
    expect(mockFetchRate).not.toHaveBeenCalled();
    expect(screen.getByText("C$140.00")).toBeInTheDocument();

    act(() => take({ rate: 1.5, date: "2026-09-26" }));
    expect(screen.getByText("C$150.00")).toBeInTheDocument();
    expect(screen.getByText("(Sep 26, 2026)")).toBeInTheDocument();
    // And with a newer page from the server.
    rerender(site({ rate: 1.6, date: "2026-09-28" }));
    expect(screen.getByText("C$160.00")).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

describe("when the server had no rate", () => {
  it("uses the rate the browser gets", async () => {
    mockFetchRate.mockResolvedValue(RATE);
    render(page(null));
    expect(price()).toBe("US$100.00");
    await settle();
    expect(price()).toBe("C$140.00");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("shows US dollars with a notice instead of a made-up rate, and keeps trying", async () => {
    jest.useFakeTimers();
    try {
      render(page(null));
      await settle();
      expect(price()).toBe("US$100.00");
      expect(screen.getByRole("status")).toHaveTextContent(NOTICE);
      expect(screen.queryByText(/1 USD =/)).toBeNull();

      mockFetchRate.mockResolvedValue(RATE);
      await act(async () => jest.advanceTimersByTime(RATE_RETRY_MS));
      expect(price()).toBe("C$140.00");
      expect(screen.queryByText(NOTICE)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("asks again when the visitor clicks CAD", async () => {
    render(page(null));
    await settle();
    mockFetchRate.mockResolvedValue(RATE);
    choose("CAD");
    await settle();
    expect(price()).toBe("C$140.00");
  });

  it("does not bother a visitor who wants US dollars", async () => {
    window.localStorage.setItem(CURRENCY_STORAGE_KEY, "USD");
    render(page(null));
    await settle();
    expect(price()).toBe("US$100.00");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});
