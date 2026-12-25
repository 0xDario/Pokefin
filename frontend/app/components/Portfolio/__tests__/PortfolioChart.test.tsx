import { fireEvent, render, screen } from "@testing-library/react";
import { calculatePortfolioSummary } from "../../../lib/portfolio";
import { USD_VIEW } from "../../../lib/purchaseCurrency";
import PortfolioChart from "../shared/PortfolioChart";

const SUMMARY = calculatePortfolioSummary([]);
const EMPTY = "Add a holding to see what your collection is worth over time.";

it.each([true, false])("says there is no data only once loading is done (loading: %s)", (loading) => {
  render(<PortfolioChart view={USD_VIEW} summary={SUMMARY} data={[]} loading={loading} timeframe="1M" onTimeframeChange={jest.fn()} />);
  expect(screen.getByRole("heading", { name: "Portfolio Value" })).toBeInTheDocument();
  expect(screen.queryByText(EMPTY) === null).toBe(loading);
});

describe("when the chart request failed", () => {
  const show = (error: "failed" | "session-expired") => {
    const onRetry = jest.fn();
    const onTimeframeChange = jest.fn();
    render(<PortfolioChart view={USD_VIEW} summary={SUMMARY} data={[]} error={error} onRetry={onRetry} timeframe="1Y" onTimeframeChange={onTimeframeChange} />);
    return { onRetry, onTimeframeChange };
  };

  it("says so, keeps the ranges and offers a retry", () => {
    const { onRetry, onTimeframeChange } = show("failed");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the chart. Please try again.");
    expect(screen.queryByText(EMPTY)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "1M" }));
    expect(onTimeframeChange).toHaveBeenCalledWith("1M");
  });

  it("asks for a new sign-in when the session has expired", () => {
    show("session-expired");
    expect(screen.getByRole("alert")).toHaveTextContent("Your session has expired. Please sign in again.");
    expect(screen.getByRole("link", { name: "Sign In" })).toHaveAttribute("href", "/auth/login?next=%2Fportfolio");
    expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
  });
});
