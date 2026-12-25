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
jest.mock("../../../lib/import", () => ({
  ...jest.requireActual("../../../lib/import"),
  processCollectrImport: jest.fn(),
  importHoldings: jest.fn(),
  calculateImportSummary: jest.fn(() => ({ total: 0, matched: 0, unmatched: 0, imported: 0, skipped: 0, errors: 0 })),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { importHoldings, processCollectrImport } from "../../../lib/import";
import { USD_VIEW } from "../../../lib/purchaseCurrency";
import AddHoldingModal from "../cards/AddHoldingModal";
import EditHoldingModal from "../cards/EditHoldingModal";
import ImportHoldingsModal from "../cards/ImportHoldingsModal";

const processMock = processCollectrImport as jest.Mock;
const importMock = importHoldings as jest.Mock;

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

  it("closed while saving: the answer closes nothing", async () => {
    const save = deferred();
    const { onClose, onAdd, unmount } = renderAdd();
    onAdd.mockReturnValue(save.promise);
    pick(1);
    fireEvent.click(screen.getByRole("button", { name: "Add Holding" }));
    unmount();
    expect(onAdd).toHaveBeenCalledTimes(1);
    await act(async () => save.resolve(null));
    expect(onClose).not.toHaveBeenCalled();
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
    unmount();
    expect(onSave).toHaveBeenCalledWith(7, { quantity: 3 });
    await act(async () => save.resolve(null));
    expect(onClose).not.toHaveBeenCalled();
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

describe("ImportHoldingsModal", () => {
  const MATCH = {
    csvRow: { set: "151", productName: "151 Booster Box", quantity: 1, averageCostPaid: 10 },
    matchedProduct: mockResults[0],
    matchConfidence: "exact",
    importStatus: "pending",
  };
  const textarea = () => screen.getByLabelText("Collectr CSV content");
  const uploadButton = () => screen.getByRole("button", { name: "Click to upload CSV file" });

  // Stays mounted and "open", as the dashboard keeps it: what the next
  // opening would show is on screen right after a close.
  function renderImport() {
    const onClose = jest.fn();
    const onSuccess = jest.fn();
    render(<ImportHoldingsModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    return { onClose, onSuccess };
  }

  async function toPreview() {
    processMock.mockResolvedValue([MATCH]);
    fireEvent.change(textarea(), { target: { value: "a,b" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
    });
  }

  it("is a named dialog that starts on the upload button, and Escape resets the wizard", () => {
    const { onClose, onSuccess } = renderImport();
    expect(screen.getByRole("dialog", { name: "Import from Collectr" })).toBeInTheDocument();
    expect(uploadButton()).toHaveFocus();
    fireEvent.change(textarea(), { target: { value: "a,b" } });
    escape(textarea());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(textarea()).toHaveValue("");
  });

  it("names each row's checkbox and moves focus into the new step", async () => {
    renderImport();
    await toPreview();
    expect(screen.getByRole("checkbox", { name: "151 - Booster Box" })).toBeChecked();
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toHaveTextContent("Matched Products (1)");
  });

  it("names the Collectr portfolio it reads, before and after a file without it", async () => {
    renderImport();
    expect(screen.getByText(/Only the Collectr portfolio named "Sealed Product" is read/)).toBeInTheDocument();
    processMock.mockResolvedValue([]);
    fireEvent.change(textarea(), { target: { value: "a,b" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent('Collectr portfolio named "Sealed Product"');
  });

  const lines = (count: number, line: string) => Array(count).fill(line).join("\n");

  it("counts a note with many line breaks as one row", async () => {
    renderImport();
    processMock.mockResolvedValue([MATCH]);
    const csv = `header,notes\nBox,"${lines(10_440, "a line")}"`;
    fireEvent.change(textarea(), { target: { value: csv } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
    });
    expect(screen.getByText("Matched Products (1)")).toBeInTheDocument();
  });

  it.each(["pasted", "uploaded"])("refuses a %s CSV with too many rows", async (how) => {
    renderImport();
    const csv = `header,notes\n${lines(10_001, "Box,")}`;
    await act(async () => {
      if (how === "pasted") {
        fireEvent.change(textarea(), { target: { value: csv } });
        fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
      } else {
        const file = new File([csv], "export.csv", { type: "text/csv" });
        file.text = async () => csv; // jsdom has no Blob.text
        fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
      }
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Too many rows (10,001). Maximum is 10,000 rows.");
    expect(processMock).not.toHaveBeenCalled();
  });

  it("does not blame the file when the product list cannot be loaded", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    renderImport();
    processMock.mockRejectedValue(new Error("57014: canceling statement"));
    fireEvent.change(textarea(), { target: { value: "a,b" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't load the product list to match your file. Please try again.");
  });

  it("closed while parsing: the result does not appear in the next opening", async () => {
    const { onClose } = renderImport();
    const parse = deferred();
    processMock.mockReturnValue(parse.promise);
    fireEvent.change(textarea(), { target: { value: "a,b" } });
    fireEvent.click(screen.getByRole("button", { name: "Process CSV" }));
    escape(textarea());
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => parse.resolve([{ csvRow: {}, matchedProduct: null, matchConfidence: "none" }]));
    expect(screen.queryByText(/Matched Products|Unmatched/)).toBeNull();
    expect(uploadButton()).toBeEnabled();
  });

  it("closed while the file is read: it is not processed", async () => {
    renderImport();
    const read = deferred();
    const file = new File(["a,b"], "export.csv", { type: "text/csv" });
    file.text = () => read.promise as Promise<string>;
    const input = screen.getByRole("dialog").querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [file] } });
    escape(textarea());
    await act(async () => read.resolve("a,b"));
    expect(processMock).not.toHaveBeenCalled();
    expect(textarea()).toHaveValue("");
  });

  it.each(["resolve", "reject"] as const)(
    "closed while importing: the portfolio is refreshed when the import ends (%s)",
    async (outcome) => {
      const { onClose, onSuccess } = renderImport();
      await toPreview();
      const run = deferred();
      importMock.mockReturnValue(run.promise);
      fireEvent.click(screen.getByRole("button", { name: "Import 1 Items" }));
      escape(screen.getByText("Importing holdings…"));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSuccess).not.toHaveBeenCalled();
      await act(async () => run[outcome]([]));
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Import Complete!")).toBeNull();
      expect(uploadButton()).toBeEnabled();
    }
  );

  it.each([
    ["Escape", () => escape(screen.getByText("Import Complete!"))],
    ["Done", () => fireEvent.click(screen.getByRole("button", { name: "Done" }))],
  ])("refreshes the portfolio when a finished import is closed with %s", async (_name, close) => {
    const { onClose, onSuccess } = renderImport();
    await toPreview();
    importMock.mockResolvedValue([MATCH]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Import 1 Items" }));
    });
    close();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    // Only once: closing the next, unused wizard does not refresh again.
    escape(textarea());
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
