import { render, screen } from "@testing-library/react";
import PortfolioChart from "../shared/PortfolioChart";

const EMPTY = "No historical data available yet";

it.each([true, false])("says there is no data only once loading is done (loading: %s)", (loading) => {
  render(<PortfolioChart data={[]} loading={loading} timeframe="1M" onTimeframeChange={jest.fn()} />);
  expect(screen.getByRole("heading", { name: "Portfolio Value" })).toBeInTheDocument();
  expect(screen.queryByText(EMPTY) === null).toBe(loading);
});
