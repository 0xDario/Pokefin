import { act, render, screen } from "@testing-library/react";
import { CurrencyProvider, useCurrency } from "../../context/CurrencyContext";
import { FIGURES_MAX_AGE_MS, figuresLoadedAt, serverPagesRenewed, retryGapMs } from "../../lib/pageAge";
import { showNewestProducts, useWithNewestPrices } from "../../lib/newestProducts";
import type { Product } from "../ProductPrices/types";
import { ScriptNotLoadedError } from "../../lib/scriptNotLoaded";
import { resetSellerSessionForTests, updateSellerSession } from "../../compare/sellerSession";
import { clearImportRun, startImportRun } from "../../lib/importRun";
import { endLeaving, startLeaving } from "../../lib/leaving";
import { forgetPortfolio, portfolioOf, type LeftChange } from "../../lib/portfolioMemory";
import FreshFigures from "../FreshFigures";

const mockRefresh = jest.fn();
let mockPathname = "/prices";
jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ refresh: mockRefresh }),
  useSelectedLayoutSegments: () => [],
}));
const mockProducts = jest.fn();
const mockRate = jest.fn();
jest.mock("../../lib/clientMarketData", () => ({ fetchMarketProductsClient: () => mockProducts() }));
jest.mock("../../lib/exchangeRate", () => ({ fetchLatestExchangeRateClient: () => mockRate() }));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));

const BUILD = "build-of-this-tab";
const NEWER = "build-of-today";
const HOUR = FIGURES_MAX_AGE_MS;
const RETRY_GAP_MS = retryGapMs(true);
const reload = jest.fn();
const fetchMock = jest.fn();
const answer = (text: string, ok = true) => ({ ok, text: async () => text });
const product = (usd_price: number, name = "Box") => ({ id: 1, usd_price, name }) as unknown as Product;

const renders: string[] = [];
const OLD = [product(100)];
function Prices() {
  const [shown] = useWithNewestPrices(OLD);
  const text = `${(shown as unknown as { name: string }).name} ${useCurrency().formatPrice(shown.usd_price)}`;
  renders.push(text);
  return <p>{text}</p>;
}
const site = () => (
  <CurrencyProvider initialRate={{ rate: 1.4, date: "2026-12-25" }}>
    <FreshFigures reload={reload} />
    <Prices />
    <input aria-label="Search" />
  </CurrencyProvider>
);

const see = (state: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
const connect = (onLine: boolean) =>
  Object.defineProperty(navigator, "onLine", { value: onLine, configurable: true });
/** Time in which the page does nothing: the computer sleeps, or the tab is hidden. */
const sleep = (ms: number) => jest.setSystemTime(Date.now() + ms);
const wait = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const comeBack = (event: Event = new Event("focus"), target: EventTarget = window) =>
  act(async () => {
    target.dispatchEvent(event);
    await jest.advanceTimersByTimeAsync(0);
  });

beforeAll(() => {
  process.env.NEXT_PUBLIC_BUILD_ID = BUILD;
  jest.useFakeTimers();
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = "/prices";
  see("visible");
  connect(true);
  fetchMock.mockResolvedValue(answer(BUILD));
  mockProducts.mockResolvedValue([product(200, "Name of today")]);
  mockRate.mockResolvedValue({ rate: 1.5, date: "2026-12-28" });
  showNewestProducts(null);
  serverPagesRenewed();
  endLeaving();
  sleep(retryGapMs(false));
  renders.length = 0;
});

it.each<[string, Event, () => EventTarget]>([
  ["the focus comes back", new Event("focus"), () => window],
  ["the tab is shown again", new Event("visibilitychange"), () => document],
  ["the connection comes back", new Event("online"), () => window],
  ["Back brings it from memory", Object.assign(new Event("pageshow"), { persisted: true }), () => window],
])("takes the newest figures when %s after an hour, once", async (_name, event, target) => {
  render(site());
  sleep(HOUR - retryGapMs(false) - 1);
  await comeBack(event, target());
  expect(fetchMock).not.toHaveBeenCalled();
  sleep(1);
  await comeBack(event, target());
  await comeBack();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(Date.now() - figuresLoadedAt()).toBeLessThan(1_000);
  expect(reload).not.toHaveBeenCalled();
});

it("does it once an hour, also for a visitor who switches tabs all day", async () => {
  render(site());
  for (let minute = 0; minute < 8 * 60; minute += 5) {
    await wait(5 * 60_000);
    await comeBack();
  }
  expect(mockRefresh).toHaveBeenCalledTimes(8);
  expect(fetchMock).toHaveBeenCalledTimes(8);
});

it("does it by itself while the page is on screen, also after the computer has slept", async () => {
  render(site());
  sleep(2 * HOUR);
  await wait(60_000);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

it("loads nothing for a page that nobody sees, or without a connection", async () => {
  render(site());
  see("hidden");
  await wait(5 * HOUR);
  see("visible");
  connect(false);
  await wait(HOUR);
  await comeBack();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(["/portfolio", "/account", "/auth/login", "/privacy"])("leaves %s alone", async (path) => {
  mockPathname = path;
  const { rerender } = render(site());
  await wait(3 * HOUR);
  expect(fetchMock).not.toHaveBeenCalled();
  // The router can still have the next page from days ago.
  mockPathname = "/market";
  rerender(site());
  await wait(0);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

// router.refresh() would leave the page for the browser's error page, or load it anew.
it.each<[string, () => unknown]>([
  ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["an error", () => Promise.resolve(answer("Internal error", false))],
  ["the page of a hotel's network", () => Promise.resolve(answer("<!DOCTYPE html><title>Sign in</title>"))],
])("changes nothing after %s, and tries again", async (_name, response) => {
  render(site());
  fetchMock.mockImplementationOnce(response);
  sleep(HOUR);
  await comeBack();
  await comeBack();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  sleep(RETRY_GAP_MS);
  await comeBack();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

describe("in a tab that is older than the release", () => {
  beforeEach(() => fetchMock.mockResolvedValue(answer(NEWER)));

  it.each(["/prices", "/box-calculator", "/compare"])(
    "reads the prices and the rate itself on %s, and shows them together",
    async (path) => {
      mockPathname = path;
      render(site());
      renders.length = 0;
      sleep(HOUR);
      await comeBack();
      await wait(0);
      // Only what gets old: the rest belongs to the page.
      expect(screen.getByText("Box C$300.00")).toBeInTheDocument();
      expect(new Set(renders)).toEqual(new Set(["Box C$300.00"]));
      expect(mockRefresh).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      await comeBack();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    ["rate", () => mockRate.mockResolvedValue(null)],
    ["prices", () => mockProducts.mockRejectedValue(new Error("down"))],
  ])("keeps both when the %s did not load, and tries again", async (_what, breakIt) => {
    breakIt();
    render(site());
    sleep(HOUR);
    await comeBack();
    await wait(0);
    expect(screen.getByText("Box C$140.00")).toBeInTheDocument();
    sleep(RETRY_GAP_MS);
    await comeBack();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([["/prices", 1], ["/compare", 0]])("loads %s anew when its own script is gone for good: %i times", async (path, times) => {
    mockPathname = path;
    mockProducts.mockRejectedValue(new ScriptNotLoadedError(new Error("404"), true));
    render(site());
    sleep(HOUR);
    await comeBack();
    await wait(0);
    expect(reload).toHaveBeenCalledTimes(times);
  });

  it.each(["/", "/market", "/product/3", "/analytics"])("loads %s anew, but not while somebody types", async (path) => {
    mockPathname = path;
    render(site());
    screen.getByLabelText("Search").focus();
    sleep(HOUR);
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    screen.getByLabelText("Search").blur();
    sleep(RETRY_GAP_MS);
    await comeBack();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, () => void]>([
    ["the shop's file", () => updateSellerSession({ upload: { fileName: "a.csv", rows: [], pictureRows: 0 } }), resetSellerSessionForTests],
    ["an import that runs", () => void startImportRun("u1", 3), () => clearImportRun("u1")],
    ["a change that was not saved", () => portfolioOf("u1").leaveUnsaved({ kind: "delete" } as LeftChange, { message: "", reason: "unclear" }), forgetPortfolio],
  ])("does not lose %s, which another page of the site has", async (_what, hold, letGo) => {
    mockPathname = "/product/3";
    act(hold);
    render(site());
    sleep(HOUR);
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    act(letGo);
    sleep(RETRY_GAP_MS);
    await comeBack();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not swallow a link that was just pressed, and the page behind it has its own turn", async () => {
    mockPathname = "/product/3";
    let arrive!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
    const { rerender } = render(site());
    sleep(HOUR);
    await comeBack();
    startLeaving("/market");
    await act(async () => arrive(answer(NEWER)));
    expect(reload).not.toHaveBeenCalled();
    // From the browser's memory: an answer of the server would come with a new document.
    mockPathname = "/market";
    rerender(site());
    await wait(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("has the page's turn also when the link was answered before /build-id", async () => {
    mockPathname = "/prices";
    const { rerender } = render(site());
    sleep(HOUR);
    let arrive!: (value: unknown) => void;
    mockProducts.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }));
    await comeBack();
    await wait(0);
    mockPathname = "/product/3";
    rerender(site());
    expect(reload).not.toHaveBeenCalled();
    await act(async () => arrive([product(200)]));
    await wait(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads after a link that led nowhere, and not into the search of the home page", async () => {
    mockPathname = "/";
    render(site());
    sleep(HOUR);
    const form = document.body.appendChild(document.createElement("form"));
    form.action = "/prices";
    form.dispatchEvent(new Event("submit", { bubbles: true }));
    form.remove();
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    sleep(RETRY_GAP_MS);
    await comeBack();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Next still has the pages from before, and shows them at the new rate.
  it.each([["at once", 0], ["later", 20 * 60_000]])("loads a page anew that Back brings up %s after the prices were renewed", async (_when, ms) => {
    const { rerender } = render(site());
    sleep(HOUR);
    await comeBack();
    await wait(0);
    expect(screen.getByText("Box C$300.00")).toBeInTheDocument();
    sleep(ms);
    mockPathname = "/product/3";
    rerender(site());
    await wait(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reads nothing twice when Back leads from one renewed page to another", async () => {
    const { rerender } = render(site());
    sleep(HOUR);
    await comeBack();
    await wait(0);
    mockPathname = "/box-calculator";
    rerender(site());
    await wait(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([["/compare", 1], ["/portfolio", 0]])("never reloads %s when the visitor has gone there meanwhile", async (path, reads) => {
    mockPathname = "/product/3";
    let arrive!: (value: unknown) => void;
    fetchMock.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    const { rerender } = render(site());
    sleep(HOUR);
    await comeBack();
    mockPathname = path;
    rerender(site());
    await act(async () => arrive(answer(NEWER)));
    await wait(0);
    expect(reload).not.toHaveBeenCalled();
    expect(mockProducts).toHaveBeenCalledTimes(reads);
  });
});
