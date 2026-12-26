import { fireEvent, render, screen, waitFor } from "@testing-library/react";

let mockPrice: number | null = null;

// The factory uses jest.requireActual + createElement rather than JSX: a
// jest.mock factory must not reference out-of-scope bindings such as the
// compiled JSX helper. Not require(): @typescript-eslint/no-require-imports
// is an error in this repo and test files are linted.
jest.mock("../shared/ProductSearchSelect", () => ({
  __esModule: true,
  default: ({ onSelect }: { onSelect: (p: unknown) => void }) => {
    const React = jest.requireActual<typeof import("react")>("react");
    return React.createElement(
      "button",
      {
        type: "button",
        onClick: () =>
          onSelect({ id: 42, usd_price: mockPrice, image_url: null, variant: null, sets: null, product_types: null }),
      },
      "pick"
    );
  },
}));

import { USD_VIEW, type MoneyView } from "../../../lib/purchaseCurrency";
import { maxPurchaseDateKey } from "../../../lib/validation";
import AddHoldingModal from "../cards/AddHoldingModal";

const addHoldingMock = jest.fn();
const CAD_VIEW: MoneyView = {
  currency: "CAD",
  latestRate: { rate: 1.4, date: "2026-09-25" },
  dailyRates: [["2025-07-04", 1.36], ["2026-01-15", 1.25]],
};

function renderModal(view: MoneyView = USD_VIEW) {
  const onClose = jest.fn();
  const result = render(<AddHoldingModal isOpen onClose={onClose} onAdd={addHoldingMock} view={view} />);
  fireEvent.click(screen.getByText("pick")); // select the product (price is cleared: usd_price null)
  return { ...result, onClose };
}

async function submit(price = "10") {
  fireEvent.change(screen.getByLabelText(/^Price Each/), { target: { value: price } });
  fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add Holding" })).not.toBeDisabled());
}

const keyOfCall = (n: number) => (addHoldingMock.mock.calls[n][0] as { client_idempotency_key: string }).client_idempotency_key;

beforeEach(() => {
  jest.clearAllMocks();
  mockPrice = null;
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FAILED = "We got no clear answer.";

it("reuses the key when the same values are retried", async () => {
  addHoldingMock.mockResolvedValueOnce(FAILED).mockResolvedValueOnce(null);
  const { onClose } = renderModal();
  await submit();
  expect(screen.getByText(FAILED)).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  await submit();
  expect(keyOfCall(0)).toMatch(UUID);
  expect(keyOfCall(1)).toBe(keyOfCall(0));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("mints a new key when a field changed after a failure", async () => {
  addHoldingMock.mockResolvedValue(FAILED);
  renderModal();
  await submit();
  fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "3" } });
  await submit();
  expect(keyOfCall(1)).not.toBe(keyOfCall(0));
});

it("mints a new key every time it is opened", async () => {
  addHoldingMock.mockResolvedValue(null);
  const first = renderModal();
  await submit();
  first.unmount();
  renderModal();
  await submit();
  expect(keyOfCall(1)).not.toBe(keyOfCall(0));
});

it("defaults to, and stops at, the latest date the database accepts", () => {
  const { container } = renderModal();
  const date = container.querySelector('input[type="date"]');
  expect(date).toHaveValue(maxPurchaseDateKey());
  expect(date).toHaveAttribute("max", maxPurchaseDateKey());
});

it("never sends a portfolio id", async () => {
  addHoldingMock.mockResolvedValue(null);
  renderModal();
  await submit();
  expect(addHoldingMock.mock.calls[0][0]).not.toHaveProperty("portfolio_id");
});

const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const sent = () => addHoldingMock.mock.calls.at(-1)![0];

it("takes the price in the currency on screen, and sends it as typed", async () => {
  addHoldingMock.mockResolvedValue(null);
  renderModal(CAD_VIEW);
  type("Price Each (CAD)", "129.99");
  await submit("129.99");
  expect(sent()).toMatchObject({ purchase_currency: "CAD", purchase_price_native: 129.99 });
  expect(sent()).not.toHaveProperty("purchase_price_usd");
});

it("keeps a typed number when only its currency is corrected, and says what it is worth", async () => {
  addHoldingMock.mockResolvedValue(null);
  renderModal(CAD_VIEW);
  type("Price Each (CAD)", "100");
  type("Purchase Date", "2026-01-20");
  expect(screen.queryByText(/^About/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "USD" }));
  expect(field("Price Each (USD)").value).toBe("100");
  expect(screen.getByText("About C$125.00 at the Jan 15, 2026 rate.")).toBeInTheDocument();
  type("Purchase Date", "2024-05-05");
  expect(screen.getByText("About C$136.00 at the Jul 4, 2025 rate, the earliest we have.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
  await waitFor(() => expect(sent()).toMatchObject({ purchase_currency: "USD", purchase_price_usd: 100 }));
});

it("suggests today's market price in the currency it is paid in, until another one is typed", () => {
  mockPrice = 50;
  renderModal(CAD_VIEW);
  expect(field("Price Each (CAD)").value).toBe("70.00");
  fireEvent.click(screen.getByRole("radio", { name: "USD" }));
  expect(field("Price Each (USD)").value).toBe("50.00");
});

describe("choosing another product", () => {
  const price = () => field("Price Each (CAD)").value;
  const pick = (usd: number | null) => {
    mockPrice = usd;
    fireEvent.click(screen.getByText("pick"));
  };

  it.each([
    ["typed after a product was chosen", 50],
    ["typed first", null],
  ])("keeps the price somebody %s", (_, firstPrice) => {
    mockPrice = firstPrice;
    renderModal(CAD_VIEW);
    type("Price Each (CAD)", "129.99");
    pick(300);
    expect(price()).toBe("129.99");
    fireEvent.click(screen.getByRole("radio", { name: "USD" }));
    expect(field("Price Each (USD)").value).toBe("129.99");
  });

  it("keeps a typed price that is the market price of the product before it", () => {
    mockPrice = 50;
    renderModal(CAD_VIEW);
    type("Price Each (CAD)", "71");
    type("Price Each (CAD)", "70.00");
    pick(300);
    expect(price()).toBe("70.00");
  });

  it("replaces our own suggestion, or empties it for a product without a price", () => {
    mockPrice = 50;
    renderModal(CAD_VIEW);
    pick(300);
    expect(price()).toBe("420.00");
    pick(null);
    expect(price()).toBe("");
  });

  it("suggests a price again after the typed one was removed", () => {
    mockPrice = 50;
    renderModal(CAD_VIEW);
    type("Price Each (CAD)", "129.99");
    type("Price Each (CAD)", "");
    pick(300);
    expect(price()).toBe("420.00");
  });
});

it("reads 1e3 as a thousand", async () => {
  addHoldingMock.mockResolvedValue(null);
  renderModal();
  type("Quantity", "1e3");
  await submit();
  expect(sent().quantity).toBe(1000);
});

it("does not take an empty price for a gift", async () => {
  renderModal();
  fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter what you paid for one. Use 0 for a gift.");
  expect(addHoldingMock).not.toHaveBeenCalled();
});

it("refuses the year 26, and offers no date before the first cards", async () => {
  renderModal();
  expect(field("Purchase Date")).toHaveAttribute("min", "1996-01-01");
  type("Purchase Date", "0026-01-15");
  expect(field("Purchase Date").validity.rangeUnderflow).toBe(true); // the browser names the limit
  await submit();
  expect(addHoldingMock).not.toHaveBeenCalled();
});

it("counts a long note and refuses one that would be cut", async () => {
  addHoldingMock.mockResolvedValue(null);
  renderModal();
  type("Notes (optional)", "x".repeat(700));
  expect(screen.queryByText(/of 1,000 characters/)).toBeNull();
  type("Notes (optional)", "x".repeat(1500));
  expect(screen.getByText("1,500 of 1,000 characters")).toBeInTheDocument();
  await submit();
  expect(screen.getByRole("alert")).toHaveTextContent("yours has 1,500");
  expect(addHoldingMock).not.toHaveBeenCalled();
  type("Notes (optional)", "x".repeat(1000));
  await submit();
  expect(sent().notes).toHaveLength(1000);
});

it("ties an error to its field until the field is changed", () => {
  render(<AddHoldingModal isOpen onClose={jest.fn()} onAdd={addHoldingMock} view={CAD_VIEW} />);
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
  save();
  expect(screen.getByRole("alert")).toHaveTextContent("Please select a product");
  fireEvent.click(screen.getByText("pick"));
  expect(screen.queryByRole("alert")).toBeNull();

  save();
  const price = field("Price Each (CAD)");
  expect(price).toBeInvalid();
  expect(price).toHaveAccessibleDescription("Enter what you paid for one. Use 0 for a gift.");
  expect(field("Quantity")).toBeValid();
  type("Price Each (CAD)", "12");
  expect(price).toBeValid();
  expect(screen.queryByRole("alert")).toBeNull();
});
