import { act, fireEvent, render, screen } from "@testing-library/react";

jest.mock("../../../components/charts/ChartBundle", () => ({
  PriceChart: ({ range, data }: { range: string; data: Array<{ usd_price: number }> }) => (
    <>
      <p>{`Chart ${range}`}</p>
      <p>{`Ends at ${data.at(-1)?.usd_price}`}</p>
    </>
  ),
}));

jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));
jest.mock("../../../lib/clientMarketData", () => ({ fetchProductHistoryClient: jest.fn() }));

import { fetchProductHistoryClient } from "../../../lib/clientMarketData";
import ProductDetailChart from "../ProductDetailChart";

const fetchHistory = fetchProductHistoryClient as jest.Mock;

const HISTORY = [1, 2].map((d) => ({ usd_price: d, recorded_at: `2026-09-0${d}T04:00:00` }));
const PRODUCT = { usd_price: 2, price_recorded_at: "2026-09-02T04:00:00" };
const radio = (name: string) => screen.getByRole("radio", { name });

it("moves through the ranges with the arrow keys, as one Tab stop", async () => {
  render(<ProductDetailChart productId={12} history={HISTORY} maxDrawdown1Y={null} product={PRODUCT} />);
  await screen.findByText("Chart 3M");
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  radio("3M").focus();

  for (const [key, range] of [
    ["ArrowRight", "6M"], ["ArrowDown", "1Y"], ["ArrowRight", "7D"], ["ArrowLeft", "1Y"], ["Home", "7D"], ["End", "1Y"], ["ArrowUp", "6M"],
  ]) {
    press(key);
    expect(radio(range)).toHaveFocus();
    expect(radio(range)).toBeChecked();
    expect(screen.getByText(`Chart ${range}`)).toBeInTheDocument();
    expect(screen.getAllByRole("radio").filter((el) => el.tabIndex === 0)).toEqual([radio(range)]);
  }
  press("a");
  expect(radio("6M")).toBeChecked();
});

it("says that the history could not be loaded, and loads it on another try", async () => {
  fetchHistory.mockRejectedValueOnce(new Error("57014")).mockResolvedValueOnce(HISTORY);
  render(<ProductDetailChart productId={12} history={null} maxDrawdown1Y={null} product={PRODUCT} />);
  expect(screen.queryByText(/Not enough price history/)).toBeNull();

  const tryAgain = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  screen.getByRole("button", { name: "Try again" }).focus();
  await tryAgain();
  expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
  expect(screen.getByText("The price history could not be loaded.")).toBeInTheDocument();
  await tryAgain();
  expect(fetchHistory).toHaveBeenLastCalledWith(12, "1Y");
  expect(await screen.findByText("Chart 3M")).toBeInTheDocument();
});

it("does not call a product without prices a failure", () => {
  render(<ProductDetailChart productId={12} history={[]} maxDrawdown1Y={null} product={{ usd_price: null, price_recorded_at: null }} />);
  expect(screen.getByText("Not enough price history yet for this product.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("ends a history that it loaded itself at the price above it, until that price is newer", async () => {
  fetchHistory.mockResolvedValueOnce([...HISTORY, { usd_price: 3, recorded_at: "2026-09-03T00:06:00" }]);
  const chart = (product: typeof PRODUCT) => (
    <ProductDetailChart productId={12} history={null} maxDrawdown1Y={null} product={product} />
  );
  const { rerender } = render(chart(PRODUCT));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(await screen.findByText("Ends at 2")).toBeInTheDocument();
  // An open tab took the newer figures.
  rerender(chart({ usd_price: 3, price_recorded_at: "2026-09-03T00:06:00" }));
  expect(screen.getByText("Ends at 3")).toBeInTheDocument();
});
