import { act, fireEvent, render, screen } from "@testing-library/react";
import type { HoldingWithProduct, ProductSearchResult } from "../types";

const mockResults: ProductSearchResult[] = [
  { id: 1, usd_price: 100, image_url: null, variant: null, sets: { name: "151", code: "MEW" }, product_types: { name: "booster_box", label: "Booster Box" } },
  { id: 2, usd_price: null, image_url: null, variant: null, sets: { name: "Obsidian Flames", code: "OBF" }, product_types: { name: "etb", label: "Elite Trainer Box" } },
];

jest.mock("../hooks", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    usePortfolioData: jest.fn(),
    useProductSearch: () => {
      const [searchQuery, setSearchQuery] = React.useState("");
      return {
        searchQuery,
        setSearchQuery,
        results: searchQuery.length >= 2 ? mockResults : [],
        total: 2,
        loading: false,
        error: null,
        retry: jest.fn(),
      };
    },
  };
});
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { USD_VIEW } from "../../../lib/purchaseCurrency";
import AddHoldingModal from "../cards/AddHoldingModal";
import EditHoldingModal from "../cards/EditHoldingModal";


beforeEach(() => jest.clearAllMocks());

/** A promise the test settles by hand, for answers that arrive late. */
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const escape = (element: Element) => fireEvent.keyDown(element, { key: "Escape" });

describe("AddHoldingModal", () => {
  const combobox = () => screen.getByRole("combobox", { name: "Product" });

  function renderAdd() {
    const onClose = jest.fn();
    const onAdd = jest.fn();
    const view = render(<AddHoldingModal isOpen onClose={onClose} onAdd={onAdd} view={USD_VIEW} />);
    return { ...view, onClose, onAdd };
  }

  function pick(presses: number) {
    fireEvent.change(combobox(), { target: { value: "15" } });
    for (let i = 0; i < presses; i += 1) fireEvent.keyDown(combobox(), { key: "ArrowDown" });
    fireEvent.keyDown(combobox(), { key: "Enter" });
  }

  it("is a named dialog with named fields that starts in the product field", () => {
    const { onClose } = renderAdd();
    expect(screen.getByRole("dialog", { name: "Add Holding" })).toBeInTheDocument();
    expect(combobox()).toHaveFocus();
    expect(screen.getByLabelText("Quantity")).toHaveAttribute("type", "number");
    expect(screen.getByLabelText("Price Each (USD)")).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByLabelText("Purchase Date")).toHaveAttribute("type", "date");
    expect(screen.getByLabelText("Notes (optional)").tagName).toBe("TEXTAREA");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    escape(screen.getByLabelText("Quantity"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fills in the product's price, and clears it for a product without one", () => {
    renderAdd();
    const price = () => screen.getByLabelText("Price Each (USD)");
    pick(1);
    expect(price()).toHaveValue("100.00");
    fireEvent.click(screen.getByRole("button", { name: /^Clear selected product/ }));
    pick(2);
    expect(price()).toHaveValue("");
  });

  it("announces an error", () => {
    renderAdd();
    fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Please select a product");
  });

  it("closed while saving: the answer closes nothing, and the form can be opened again as it was", async () => {
    const save = deferred();
    const { onClose, onAdd, unmount } = renderAdd();
    onAdd.mockReturnValue(save.promise);
    pick(1);
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Notes (optional)"), { target: { value: "shelf 3" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
    const [sent, left] = onAdd.mock.calls[0];
    // It says so itself while it is open.
    expect(left()).toBeNull();
    unmount();
    expect(onAdd).toHaveBeenCalledTimes(1);
    await act(async () => save.resolve(null));
    expect(onClose).not.toHaveBeenCalled();

    const change = left();
    expect(change).toMatchObject({ kind: "add", product: mockResults[0] });
    onAdd.mockResolvedValue(null);
    render(<AddHoldingModal isOpen onClose={onClose} onAdd={onAdd} view={USD_VIEW} unsaved={{ ...change, message: "No answer" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("No answer");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Add Holding" })));
    // The same key: a holding that did arrive is not added twice.
    expect(onAdd.mock.calls[1][0]).toEqual(sent);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("EditHoldingModal", () => {
  const holding = {
    id: 7,
    quantity: 2,
    purchase_price_usd: 12.5,
    purchase_date: "2026-01-02",
    notes: "",
    products: { id: 1, usd_price: 20, image_url: null, variant: null, url: "", sets: { name: "151" }, product_types: { name: "booster_box", label: "Booster Box" } },
  } as unknown as HoldingWithProduct;

  function renderEdit() {
    const onClose = jest.fn();
    const onSave = jest.fn();
    const view = render(
      <EditHoldingModal holding={holding} isOpen onClose={onClose} onSave={onSave} view={USD_VIEW} />
    );
    return { ...view, onClose, onSave };
  }

  it("is a named dialog that starts in the filled-in quantity field", () => {
    const { onClose } = renderEdit();
    expect(screen.getByRole("dialog", { name: "Edit Holding" })).toBeInTheDocument();
    const quantity = screen.getByLabelText<HTMLInputElement>("Quantity");
    expect(quantity).toHaveFocus();
    expect(quantity.value).toBe("2");
    expect(screen.getByLabelText<HTMLInputElement>("Price Each (USD)").value).toBe("12.50");
    expect(screen.getByLabelText("Purchase Date")).toHaveValue("2026-01-02");
    expect(screen.getByLabelText("Notes (optional)")).toHaveValue("");
    escape(quantity);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closed while saving: the answer closes nothing", async () => {
    const save = deferred();
    const { onClose, onSave, unmount } = renderEdit();
    onSave.mockReturnValue(save.promise);
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    const left = onSave.mock.calls[0][2];
    expect(left()).toBeNull();
    unmount();
    expect(onSave.mock.calls).toEqual([[7, { quantity: 3 }, left]]);
    await act(async () => save.resolve(null));
    expect(onClose).not.toHaveBeenCalled();

    // Opened again, it still knows what the lost attempt may have saved.
    const change = left();
    expect(change).toMatchObject({ kind: "edit", holding });
    onSave.mockResolvedValue(null);
    render(
      <EditHoldingModal holding={holding} isOpen onClose={onClose} onSave={onSave} view={USD_VIEW} unsaved={{ ...change, message: "No answer" }} />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("No answer");
    expect(screen.getByLabelText<HTMLInputElement>("Quantity").value).toBe("3");
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "2" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Changes" })));
    expect(onSave).toHaveBeenLastCalledWith(7, { quantity: 2 }, expect.any(Function));
  });

  it("does not promise that closing it stops a save", async () => {
    const save = deferred();
    const { onClose, onSave } = renderEdit();
    onSave.mockReturnValue(save.promise);
    expect(screen.getByText("Cancel")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(screen.queryByText("Cancel")).toBeNull();
    fireEvent.click(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => save.resolve("No answer"));
    expect(screen.getByText("Cancel")).toBeInTheDocument();
  });
});

describe("EditHoldingModal after an answer that was lost", () => {
  const holding = {
    id: 7,
    quantity: 1,
    purchase_price_usd: 33.33333,
    purchase_date: "2026-01-02",
    notes: "shelf 3",
    products: null,
  } as unknown as HoldingWithProduct;
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Changes" })));

  // The change may have been saved, so the old value has to be sent as well.
  it("sends a value that was put back, and still no field that was never touched", async () => {
    const onClose = jest.fn();
    const onSave = jest.fn().mockResolvedValueOnce("No answer").mockResolvedValueOnce("No answer").mockResolvedValue(null);
    render(<EditHoldingModal holding={holding} isOpen onClose={onClose} onSave={onSave} view={USD_VIEW} />);
    type("Quantity", "5");
    await save();
    type("Quantity", "1");
    type("Price Each (USD)", "40");
    await save();
    type("Price Each (USD)", "33.33333");
    await save();
    expect(onSave.mock.calls.map(([, updates]) => updates)).toEqual([
      { quantity: 5 },
      { quantity: 1, purchase_currency: "USD", purchase_price_usd: 40 },
      { quantity: 1, purchase_currency: "USD", purchase_price_usd: 33.33333 },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
