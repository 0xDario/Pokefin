import { fireEvent, render, screen, waitFor } from "@testing-library/react";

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
          onSelect({ id: 42, usd_price: null, image_url: null, variant: null, sets: null, product_types: null }),
      },
      "pick"
    );
  },
}));
jest.mock("../../../lib/portfolioApi", () => ({ addHolding: jest.fn() }));

import { addHolding } from "../../../lib/portfolioApi";
import { maxPurchaseDateKey } from "../../../lib/validation";
import AddHoldingModal from "../cards/AddHoldingModal";

const addHoldingMock = addHolding as jest.Mock;
const SAVED = { id: 9, product_id: 42 };

function renderModal() {
  const onSuccess = jest.fn();
  const onClose = jest.fn();
  const view = render(<AddHoldingModal isOpen onClose={onClose} onSuccess={onSuccess} />);
  fireEvent.click(screen.getByText("pick")); // select the product (price is cleared: usd_price null)
  return { ...view, onSuccess, onClose };
}

async function submit(price = "10") {
  fireEvent.change(screen.getAllByRole("spinbutton")[1], { target: { value: price } }); // [0] is quantity
  fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add Holding" })).not.toBeDisabled());
}

const keyOfCall = (n: number) => (addHoldingMock.mock.calls[n][0] as { client_idempotency_key: string }).client_idempotency_key;

beforeEach(() => jest.clearAllMocks());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FAILED = { status: "error", message: "Network error. Check your connection and try again." };

it("reuses the key when the same values are retried", async () => {
  addHoldingMock.mockResolvedValueOnce(FAILED).mockResolvedValueOnce({ status: "duplicate", holding: SAVED });
  const { onSuccess, onClose } = renderModal();
  await submit();
  expect(screen.getByText(FAILED.message)).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  await submit();
  expect(keyOfCall(0)).toMatch(UUID);
  expect(keyOfCall(1)).toBe(keyOfCall(0));
  expect(onSuccess).toHaveBeenCalledWith(SAVED);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("mints a new key when a field changed after a failure", async () => {
  addHoldingMock.mockResolvedValue(FAILED);
  renderModal();
  await submit();
  fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "3" } });
  await submit();
  expect(keyOfCall(1)).not.toBe(keyOfCall(0));
});

it("mints a new key every time it is opened", async () => {
  addHoldingMock.mockResolvedValue({ status: "inserted", holding: SAVED });
  const first = renderModal();
  await submit();
  first.unmount();
  const second = renderModal();
  await submit();
  expect(second.onSuccess).toHaveBeenCalledWith(SAVED);
  expect(keyOfCall(1)).not.toBe(keyOfCall(0));
});

it("defaults to, and stops at, the latest date the database accepts", () => {
  const { container } = renderModal();
  const date = container.querySelector('input[type="date"]');
  expect(date).toHaveValue(maxPurchaseDateKey());
  expect(date).toHaveAttribute("max", maxPurchaseDateKey());
});

it("never sends a portfolio id", async () => {
  addHoldingMock.mockResolvedValue({ status: "inserted", holding: SAVED });
  renderModal();
  await submit();
  expect(addHoldingMock.mock.calls[0][0]).not.toHaveProperty("portfolio_id");
});
