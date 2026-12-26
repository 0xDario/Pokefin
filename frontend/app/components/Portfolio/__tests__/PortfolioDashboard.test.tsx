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

let mockMounts = 0;
const mockHookState = {
  portfolio: { id: 7, user_id: "u1", name: "My Portfolio", created_at: "", updated_at: "" },
  holdings: [mockHolding],
  summary: {
    total_cost_basis: 0, priced_cost_basis: 0, total_current_value: 0, total_gain_loss: 0,
    total_gain_loss_percent: 0, holdings_count: 1, unpriced_holdings_count: 0, unique_products_count: 1,
    priced_products_count: 1, unavailable_prices_count: 0,
  },
  history: [],
  loading: false,
  historyLoading: false,
  error: null,
  outdated: false,
  refreshing: false,
  timeframe: "1M",
  setTimeframe: jest.fn(),
  refresh: jest.fn(),
  addHolding: jest.fn(),
  updateHolding: jest.fn(),
  deleteHolding: jest.fn(),
  importRun: null as ImportRun | null,
};
jest.mock("../hooks", () => ({ usePortfolioData: () => mockHookState }));
jest.mock("../../../lib/importRun", () => ({
  ...jest.requireActual("../../../lib/importRun"),
  clearImportRun: jest.fn(),
}));
jest.mock("../shared/PortfolioSummaryCard", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/PortfolioChart", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/AllocationChart", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/AddHoldingModal", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/EditHoldingModal", () => ({ __esModule: true, default: () => null }));
jest.mock("../cards/ImportHoldingsModal", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  // Counts its mounts: an import that goes on behind the page must not lose its state.
  function ImportStub(props: Record<"onHide" | "onShow" | "onClose", () => void> & { isOpen: boolean }) {
    const [mount] = React.useState(() => (mockMounts += 1));
    return React.createElement(
      "div",
      { "data-testid": "import" },
      `${props.isOpen ? "open" : "behind"} ${mount}`,
      ...(["onHide", "onShow", "onClose"] as const).map((name) =>
        React.createElement("button", { key: name, onClick: props[name] }, name)
      )
    );
  }
  return { __esModule: true, default: ImportStub };
});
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

import { clearImportRun, type ImportRun } from "../../../lib/importRun";
import { PortfolioApiError } from "../../../lib/portfolioApi";
import PortfolioDashboard from "../PortfolioDashboard";

const deleteHoldingMock = mockHookState.deleteHolding;

beforeEach(() => {
  jest.clearAllMocks();
  mockHookState.holdings = [mockHolding];
  mockHookState.outdated = false;
  mockHookState.refreshing = false;
  mockHookState.summary.unavailable_prices_count = 0;
  mockHookState.importRun = null;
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

it("keeps an import that goes on after its dialog was closed, until it is closed for good", () => {
  render(<PortfolioDashboard />);
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const importButton = screen.getByRole("button", { name: "Import" });
  press("Import");
  expect(screen.getByTestId("import")).toHaveTextContent("open 1");
  press("onHide");
  expect(screen.getByTestId("import")).toHaveTextContent("behind 1");
  // Import leads back to the one that runs instead of starting another.
  press("Import");
  expect(screen.getByTestId("import")).toHaveTextContent("open 1");
  press("onHide");
  press("onShow");
  expect(screen.getByTestId("import")).toHaveTextContent("open 1");
  expect(importButton).toHaveFocus();
  press("onHide");
  importButton.blur();
  press("onClose");
  expect(screen.queryByTestId("import")).toBeNull();
  expect(importButton).toHaveFocus();
  press("Import");
  expect(screen.getByTestId("import")).toHaveTextContent("open 2");
});

describe("an import whose dialog is gone, because the page was left or the session ended", () => {
  const RUN: ImportRun = { userId: "u1", total: 600, saved: 500, failed: 0, end: null };
  const show = (run: Partial<ImportRun>) => {
    mockHookState.importRun = { ...RUN, ...run };
    return render(<PortfolioDashboard />);
  };
  const stopped = (reason: PortfolioApiError["reason"], message = "") => ({ problem: new PortfolioApiError(message, 0, reason) });

  it("is shown while it runs, and no other can start next to it", () => {
    show({});
    expect(screen.getByRole("status")).toHaveTextContent("Importing 500 of 600… Keep Pokéfin open until it is done.");
    expect(screen.queryByRole("button", { name: /Close/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
  });

  it.each<[string, Partial<ImportRun>, RegExp]>([
    ["well", { saved: 600, end: { problem: null } }, /^Import complete\. 600 holdings added to your portfolio\.$/],
    ["with failed rows", { saved: 598, failed: 2, end: { problem: null } }, /^598 of 600 rows were imported\. 2 failed\. Import the file again/],
    ["refused", { end: stopped("refused", "Too many requests.") }, /500 of 600 rows were saved\. The reason: Too many requests\. Import the file again to add what is missing/],
    ["without an answer", { end: stopped("unclear") }, /500 of 600 rows were saved\. Then we got no answer, so a few more may be saved/],
    ["with the session", { end: stopped("signedOut", "Please sign in again.") }, /500 of 600 rows were saved\. Your session had ended\. Import the file again/],
    ["with another account", { end: stopped("accountChanged") }, /500 of 600 rows were saved\. Another account had signed in/],
  ])("says how it ended: %s", (_how, run, text) => {
    show(run);
    expect(screen.getByRole("status")).toHaveTextContent(text);
    fireEvent.click(screen.getByRole("button", { name: "Close this message" }));
    expect(clearImportRun).toHaveBeenCalledTimes(1);
    expect(clearImportRun).toHaveBeenCalledWith("u1");
    expect(screen.getByRole("button", { name: "Import" })).toHaveFocus();
  });

  it("stays on the page when the dialog is only opened and closed, until another import has run", () => {
    const { rerender } = show({ end: stopped("unclear") });
    const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    press("Import");
    expect(screen.queryByRole("status")).toBeNull();
    press("onClose");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(clearImportRun).not.toHaveBeenCalled();
    press("Import");
    mockHookState.importRun = { ...RUN, saved: 100, total: 100, end: { problem: null } };
    rerender(<PortfolioDashboard />);
    press("onClose");
    expect(clearImportRun).toHaveBeenCalledTimes(1);
    expect(clearImportRun).toHaveBeenCalledWith("u1");
  });
});

describe("when current prices could not be loaded", () => {
  it("says so, tries again without losing the focus, and gives it back when it worked", () => {
    mockHookState.summary.unavailable_prices_count = 1;
    const { rerender } = render(<PortfolioDashboard />);
    expect(screen.getByRole("alert")).toHaveTextContent("Current prices could not be loaded, so values and gains are missing.");
    const retry = screen.getByRole("button", { name: "Try Again" });
    retry.focus();
    fireEvent.click(retry);
    mockHookState.refreshing = true;
    rerender(<PortfolioDashboard />);
    expect(screen.getByRole("button", { name: "Loading…" })).toHaveFocus();
    fireEvent.click(retry);
    expect(mockHookState.refresh).toHaveBeenCalledTimes(1);
    mockHookState.refreshing = false;
    mockHookState.summary.unavailable_prices_count = 0;
    rerender(<PortfolioDashboard />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Import" })).toHaveFocus();
  });
});
