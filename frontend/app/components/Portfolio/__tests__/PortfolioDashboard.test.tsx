import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HoldingWithProduct } from "../types";

const mockHolding = {
  id: 1,
  products: {
    sets: { name: "Surging Sparks" },
    product_types: { label: "Booster Box", name: "booster_box" },
    variant: null,
  },
} as unknown as HoldingWithProduct;

const mockHookState = {
  portfolio: { id: 7, user_id: "u1", name: "My Portfolio", created_at: "", updated_at: "" },
  holdings: [mockHolding],
  summary: {
    total_cost_basis: 0, priced_cost_basis: 0, total_current_value: 0, total_gain_loss: 0,
    total_gain_loss_percent: 0, holdings_count: 1, unpriced_holdings_count: 0, unique_products_count: 1,
    priced_products_count: 1,
  },
  history: [],
  loading: false,
  historyLoading: false,
  error: null,
  outdated: false,
  timeframe: "1M",
  setTimeframe: jest.fn(),
  refresh: jest.fn(),
  addHolding: jest.fn(),
  updateHolding: jest.fn(),
  deleteHolding: jest.fn(),
};
jest.mock("../hooks", () => ({ usePortfolioData: () => mockHookState }));
jest.mock("../shared/PortfolioSummaryCard", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/PortfolioChart", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/AllocationChart", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/AddHoldingModal", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/EditHoldingModal", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/ImportHoldingsModal", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/HoldingsTable", () => ({
  __esModule: true,
  default: ({ holdings, onDelete }: { holdings: unknown[]; onDelete: (holding: unknown) => void }) => {
    const React = jest.requireActual<typeof import("react")>("react");
    return React.createElement(
      "button",
      { type: "button", onClick: () => onDelete(holdings[0]) },
      "Delete row 1"
    );
  },
}));

import PortfolioDashboard from "../PortfolioDashboard";

const deleteHoldingMock = mockHookState.deleteHolding;

beforeEach(() => {
  jest.clearAllMocks();
  mockHookState.holdings = [mockHolding];
  mockHookState.outdated = false;
});

it("confirms in a dialog, then deletes", async () => {
  deleteHoldingMock.mockResolvedValue(null);
  render(<PortfolioDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "Delete row 1" }));
  const dialog = screen.getByRole("dialog", { name: "Delete this holding?" });
  expect(dialog).toHaveTextContent("Surging Sparks Booster Box will be removed from your portfolio.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete holding" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleteHoldingMock).toHaveBeenCalledWith(1);
});

it("does nothing when the dialog is cancelled", () => {
  render(<PortfolioDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "Delete row 1" }));
  const dialog = screen.getByRole("dialog", { name: "Delete this holding?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(deleteHoldingMock).not.toHaveBeenCalled();
});

it("shows a failure inside the dialog instead of alert()", async () => {
  const alertSpy = jest.spyOn(window, "alert").mockImplementation(() => {});
  deleteHoldingMock.mockResolvedValue("We couldn't delete this holding. Please try again.");
  render(<PortfolioDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "Delete row 1" }));
  const dialog = screen.getByRole("dialog", { name: "Delete this holding?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete holding" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "We couldn't delete this holding. Please try again."
  );
  expect(alertSpy).not.toHaveBeenCalled();
  alertSpy.mockRestore();
});

it("renders no second heading or tagline", () => {
  render(<PortfolioDashboard />);
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  expect(screen.queryByText(/Track your Pok/)).toBeNull();
  expect(screen.getByRole("button", { name: /Add Holding/ })).toBeInTheDocument();
});

it("closes the question when the holding turns out to be gone", async () => {
  // The answer got lost, and the refresh that followed no longer lists it.
  deleteHoldingMock.mockResolvedValue("We couldn't reach Pokéfin.");
  const { rerender } = render(<PortfolioDashboard />);
  fireEvent.click(screen.getByRole("button", { name: "Delete row 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete holding" }));
  await screen.findByRole("alert");
  mockHookState.holdings = [];
  rerender(<PortfolioDashboard />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps the page and offers a retry when a refresh failed", () => {
  mockHookState.outdated = true;
  render(<PortfolioDashboard />);
  expect(screen.getByRole("alert")).toHaveTextContent("this page may be out of date");
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(mockHookState.refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Delete row 1" })).toBeInTheDocument();
});
