import { TextDecoder } from "node:util";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { HoldingWithProduct, NewHoldingInput } from "../types";

jest.mock("../../../lib/portfolio", () => ({
  ...jest.requireActual("../../../lib/portfolio"),
  getAllProducts: jest.fn(),
  searchProducts: jest.fn(),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { getAllProducts, searchProducts } from "../../../lib/portfolio";
import { PortfolioApiError } from "../../../lib/portfolioApi";
import type { ImportRowResult } from "../../../lib/portfolioInput";
import { collectrCsv } from "../../../lib/testing/collectr";
import { currencyWrapper } from "../../../lib/testing/currency";
import { REAL_CATALOGUE } from "../../../lib/testing/realCatalogue";
import ImportHoldingsModal from "../cards/ImportHoldingsModal";
import type { SendRows } from "../cards/import/useImportPreview";

Object.assign(globalThis, { TextDecoder });

type Fields = Parameters<typeof collectrCsv>[0];
const SPARKS = { set: "Surging Sparks", name: "Surging Sparks Booster Box", cost: "400", quantity: "1" };
const RIVALS = { cost: "100", quantity: "2" };
const productId = (code: string, type: string) =>
  REAL_CATALOGUE.find((p) => p.sets?.code === code && p.product_types?.name === type)!.id;
const holdingFor = (row: NewHoldingInput) => ({ purchase_price_usd: 0, ...row }) as unknown as HoldingWithProduct;

const allSaved: SendRows = async (rows, onAnswer) => {
  onAnswer(rows.map((_, index): ImportRowResult => ({ index, status: "imported" })));
  return null;
};

/** The dialog in a page that keeps the holdings, as the dashboard does. */
function open({ currency = "CAD" as "USD" | "CAD", holdings = [] as HoldingWithProduct[], outdated = false } = {}) {
  const onImport = jest.fn(allSaved);
  const refresh = jest.fn();
  const onClose = jest.fn();
  let setHoldings!: (holdings: HoldingWithProduct[]) => void;
  function Page() {
    const [current, set] = useState(holdings);
    setHoldings = set;
    return <ImportHoldingsModal onClose={onClose} holdings={current} outdated={outdated} refresh={refresh} onImport={onImport} />;
  }
  render(<Page />, { wrapper: currencyWrapper(currency, 1.4) });
  return { onImport, refresh, onClose, setHoldings: (next: HoldingWithProduct[]) => act(() => setHoldings(next)) };
}

const textarea = () => screen.getByLabelText("Collectr CSV content");
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
async function paste(text: string) {
  fireEvent.change(textarea(), { target: { value: text } });
  await press("Process CSV");
}
const preview = (...fields: Fields[]) => paste(collectrCsv(...fields));
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name });
const rowOf = (name: string | RegExp) => within(screen.getAllByText(name)[0].closest("li")!);

beforeEach(() => {
  (getAllProducts as jest.Mock).mockReset().mockResolvedValue(REAL_CATALOGUE);
  (searchProducts as jest.Mock).mockReset().mockResolvedValue({ products: [], total: 0 });
});

describe("the upload step", () => {
  it("is a named dialog that starts on the upload button", () => {
    open();
    expect(screen.getByRole("dialog", { name: "Import from Collectr" })).toBeInTheDocument();
    expect(button("Click to upload CSV file")).toHaveFocus();
  });

  it("shows a problem with the file next to the button, and keeps the text", async () => {
    open();
    await paste("a,b\nc,d");
    expect(screen.getByRole("alert")).toHaveTextContent(/first line must name the columns/);
    expect(button("Click to upload CSV file").nextElementSibling).toBe(screen.getByRole("alert"));
    expect(textarea()).toHaveValue("a,b\nc,d");
  });

  it("does not blame the file when the product list cannot be loaded", async () => {
    (getAllProducts as jest.Mock).mockRejectedValue(new Error("57014: canceling statement"));
    open();
    await preview({});
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't load the product list to match your file. Please try again.");
  });

  const upload = async (file: File, bytes: Uint8Array) => {
    file.arrayBuffer = async () => bytes.buffer as ArrayBuffer; // jsdom has none
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    });
  };

  it("reads a file that Excel saved in its own encoding", async () => {
    open();
    const text = collectrCsv({ set: "Pokémon GO", name: "Pokémon GO Elite Trainer Box", category: "Pokémon" });
    await upload(new File([], "export.csv", { type: "text/csv" }), Uint8Array.from(text, (char) => char.charCodeAt(0)));
    expect(box("Pokemon GO Elite Trainer Box")).toBeChecked();
  });

  it("refuses another kind of file", async () => {
    open();
    await upload(new File([], "export.pdf", { type: "application/pdf" }), new Uint8Array());
    expect(screen.getByRole("alert")).toHaveTextContent(/This is not a CSV file/);
  });
});

describe("the preview", () => {
  it("ticks what is certain, asks about the rest, and moves the focus into the step", async () => {
    open();
    await preview(SPARKS, { ...SPARKS, name: "Surging Sparks Booster Box Case" }, { ...SPARKS, name: "Surging Sparks Mini Tin" });
    expect(box("Surging Sparks Booster Box")).toBeChecked();
    expect(box("Surging Sparks Booster Box Case")).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Please check (1)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Matched (1)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Not tracked by Pokéfin (1)" })).toBeInTheDocument();
    expect(button("Import 1 row")).toBeEnabled();
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toHaveTextContent("The costs in this file are in");
  });

  it("takes a suggestion, and the focus stays on the row", async () => {
    const { onImport } = open();
    await preview({ ...SPARKS, name: "Surging Sparks Booster Box Case", quantity: "6", cost: "300" });
    await press("Use Surging Sparks Booster Box C$140.00");
    expect(box("Surging Sparks Booster Box")).toBeChecked();
    await waitFor(() => expect(box("Surging Sparks Booster Box")).toHaveFocus());
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ product_id: productId("SSP", "booster_box"), quantity: 6, purchase_price_native: 300 }]);
  });

  it("lets the visitor find the product with the search", async () => {
    const chosen = REAL_CATALOGUE.find((p) => p.sets?.code === "SSP" && p.product_types?.name === "etb")!;
    (searchProducts as jest.Mock).mockResolvedValue({ products: [chosen], total: 1 });
    const { onImport } = open();
    await preview({ ...SPARKS, set: "Nowhere", name: "Sparks Trainer Thing" });
    await press(/^Search for the product/);
    fireEvent.change(screen.getByRole("combobox", { name: "Product" }), { target: { value: "sparks etb" } });
    fireEvent.click(await screen.findByRole("option"));
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ product_id: chosen.id }]);
  });

  it.each([
    ["CAD", {}, { purchase_currency: "CAD", purchase_price_native: 400 }, "1 × C$400.00, bought Jun 8, 2025"],
    ["USD", {}, { purchase_currency: "USD", purchase_price_usd: 400 }, "1 × US$400.00, bought Jun 8, 2025"],
    ["CAD", { cost: "US$400" }, { purchase_currency: "USD", purchase_price_usd: 400 }, "1 × US$400.00, bought Jun 8, 2025"],
  ] as const)("on a site in %s with %j it saves %j", async (currency, change, expected, line) => {
    const { onImport } = open({ currency });
    await preview({ ...SPARKS, ...change });
    expect(rowOf("Surging Sparks Booster Box").getByText(line)).toBeInTheDocument();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([expected]);
  });

  it("asks for the currency, and shows the costs in the chosen one", async () => {
    open();
    await preview(SPARKS);
    const costs = within(screen.getByRole("group", { name: "The costs in this file are in" }));
    expect(costs.getByLabelText("Canadian dollars (CAD)")).toBeChecked();
    fireEvent.click(costs.getByLabelText("US dollars (USD)"));
    expect(screen.getByText("1 × US$400.00, bought Jun 8, 2025")).toBeInTheDocument();
  });

  it("offers every portfolio of the file", async () => {
    open();
    await preview({ ...SPARKS, portfolio: "Main" }, { ...RIVALS, portfolio: "My Sealed" });
    expect(button("Import 2 rows")).toBeEnabled();
    fireEvent.click(box("Main (1)"));
    expect(button("Import 1 row")).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: "Surging Sparks Booster Box" })).toBeNull();
    fireEvent.click(box("My Sealed (1)"));
    expect(button("Import 0 rows")).toBeDisabled();
  });

  it("holds a row back until its values can be used", async () => {
    const { onImport } = open();
    await preview({ ...SPARKS, quantity: "two", cost: "", date: "someday" });
    expect(box("Surging Sparks Booster Box")).toBeDisabled();
    expect(screen.getByText(/We can't use the quantity "two"/)).toBeInTheDocument();
    await press(/^Change/);
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "2" } });
    // The wheel scrolls the dialog instead of changing the number.
    screen.getByLabelText("Quantity").focus();
    fireEvent.wheel(screen.getByLabelText("Quantity"));
    expect(screen.getByLabelText("Quantity")).not.toHaveFocus();
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "0" } });
    expect(box("Surging Sparks Booster Box")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Purchase Date"), { target: { value: "2025-01-02" } });
    expect(box("Surging Sparks Booster Box")).toBeChecked();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ quantity: 2, purchase_price_native: 0, purchase_date: "2025-01-02" }]);
  });

  it("fills missing costs only when asked, in the currency of the file", async () => {
    open();
    await preview({ ...SPARKS, cost: "" }, { ...RIVALS, cost: "" }, { ...RIVALS, cost: "free" });
    expect(button("Import 0 rows")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("today's market price"));
    expect(button("Import 2 rows")).toBeEnabled();
    expect(screen.getByText("1 × C$140.00, bought Jun 8, 2025")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("US dollars (USD)"));
    expect(screen.getByText("1 × US$100.00, bought Jun 8, 2025")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("a cost of 0"));
    expect(screen.getByText("1 × US$0.00, bought Jun 8, 2025")).toBeInTheDocument();
  });

  it("asks once how to read dates that can mean two days", async () => {
    open();
    await preview({ ...SPARKS, date: "6/8/2025" }, { ...RIVALS, date: "7/8/2025" });
    expect(button("Import 0 rows")).toBeDisabled();
    fireEvent.click(within(screen.getByRole("group", { name: "Dates such as 6/8/2025 start with" })).getByLabelText("the day"));
    expect(button("Import 2 rows")).toBeEnabled();
    expect(screen.getByText("1 × C$400.00, bought Aug 6, 2025")).toBeInTheDocument();
  });

  it("says what it does not list", async () => {
    open();
    await preview(SPARKS, { name: "Mew", number: "1" }, { name: "Pikachu", number: "2" }, { category: "Lorcana" });
    expect(screen.getByText(/^Not listed: 2 single cards and 1 product of another game\./)).toBeInTheDocument();
  });

  it("unticks and ticks all rows, and shows a long list in parts", async () => {
    open();
    await preview(...Array.from({ length: 60 }, (_, i) => ({ ...SPARKS, cost: String(i + 1) })));
    expect(screen.getAllByRole("checkbox")).toHaveLength(50);
    await press("Show 10 more of 60");
    expect(screen.getAllByRole("checkbox")).toHaveLength(60);
    await press("Untick all");
    expect(button("Import 0 rows")).toBeDisabled();
    await press("Tick all");
    expect(button("Import 60 rows")).toBeEnabled();
  });
});

describe("a file that was imported before", () => {
  it("is not ticked, also when the holdings arrive later", async () => {
    const { onImport, refresh, setHoldings } = open();
    await preview(SPARKS, RIVALS);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(button("Import 2 rows")).toBeEnabled();
    await press("Import 2 rows");
    const saved = onImport.mock.calls[0][0].map(holdingFor);
    setHoldings(saved);
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();

    // The same file once more, in a dialog of its own.
    document.body.innerHTML = "";
    const again = open();
    await preview(SPARKS, RIVALS);
    again.setHoldings(saved);
    expect(screen.getByText("2 rows seem to be in your portfolio already, so they are not ticked.")).toBeInTheDocument();
    expect(button("Import 0 rows")).toBeDisabled();
    // "Again, please" is still possible.
    fireEvent.click(box("Surging Sparks Booster Box"));
    expect(button("Import 1 row")).toBeEnabled();
  });

  it("says so when the holdings could not be checked", async () => {
    open({ outdated: true });
    await preview(SPARKS);
    expect(screen.getByText(/We couldn't check your latest holdings/)).toBeInTheDocument();
  });
});

describe("the import", () => {
  it("lists the rows that failed with the reason, and lets the visitor fix them", async () => {
    const { onImport } = open();
    onImport.mockImplementationOnce(async (_rows, onAnswer) => {
      onAnswer([{ index: 0, status: "error", error: "Product no longer exists" }, { index: 1, status: "duplicate" }]);
      return null;
    });
    await preview(SPARKS, RIVALS, { ...SPARKS, name: "Surging Sparks Mini Tin" });
    await press("Import 2 rows");
    expect(screen.getByRole("heading", { name: "Some rows were not imported" })).toBeInTheDocument();
    expect(screen.getByText("Row 2: Surging Sparks Booster Box")).toBeInTheDocument();
    expect(screen.getByText("Product no longer exists")).toBeInTheDocument();
    const figures = screen.getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(figures).toEqual([["Imported", "1"], ["Skipped", "1"], ["Failed", "1"]]);
    await press("Back to the list");
    expect(screen.getByText("Not imported: Product no longer exists")).toBeInTheDocument();
    await press("Import 1 row");
    expect(onImport.mock.calls[1][0]).toEqual([onImport.mock.calls[0][0][0]]);
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();
    expect(screen.getByText("2 holdings added to your portfolio.")).toBeInTheDocument();
  });

  it("does not celebrate when nothing was imported", async () => {
    const { onImport } = open();
    onImport.mockImplementationOnce(async (_rows, onAnswer) => {
      onAnswer([{ index: 0, status: "error", error: "No" }]);
      return null;
    });
    await preview(SPARKS);
    await press("Import 1 row");
    expect(screen.getByRole("heading", { name: "Nothing was imported" })).toBeInTheDocument();
  });

  it("that breaks off keeps the saved rows, and sends the rest with the same keys", async () => {
    const { onImport, setHoldings } = open();
    onImport.mockImplementationOnce(async (_rows, onAnswer) => {
      onAnswer([{ index: 0, status: "imported" }]);
      return new PortfolioApiError("offline", 0, "unclear");
    });
    await preview(SPARKS, RIVALS, { ...RIVALS, cost: "7" });
    await press("Import 3 rows");
    expect(screen.getByRole("alert")).toHaveTextContent(/^1 of 3 rows are in your portfolio now\. We got no answer for the rest.*Nothing is added twice\.$/);
    const sent = onImport.mock.calls[0][0];
    expect(screen.getByText("Imported")).toBeInTheDocument();
    // What they were sent as must not change any more.
    expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();
    expect(screen.getByRole("group", { name: "The costs in this file are in" })).toBeDisabled();
    // The refreshed portfolio shows that one of the two did arrive.
    setHoldings([sent[0], sent[1]].map(holdingFor));
    await press("Import 1 row");
    expect(onImport.mock.calls[1][0]).toEqual([sent[2]]);
  });

  it("keeps the values of a row whose answer was lost, whatever is chosen afterwards", async () => {
    const { onImport } = open();
    onImport.mockResolvedValueOnce(new PortfolioApiError("offline", 0, "unclear"));
    await preview({ ...SPARKS, cost: "" });
    fireEvent.click(screen.getByLabelText("today's market price"));
    await press("Import 1 row");
    fireEvent.click(screen.getByLabelText("a cost of 0"));
    await press("Import 1 row");
    expect(onImport.mock.calls[1][0]).toEqual(onImport.mock.calls[0][0]);
  });

  it("shows why the server refused", async () => {
    const { onImport } = open();
    onImport.mockResolvedValueOnce(new PortfolioApiError("Too many requests. Please wait a minute and try again.", 429));
    await preview(SPARKS);
    await press("Import 1 row");
    expect(screen.getByRole("alert")).toHaveTextContent("Too many requests. Please wait a minute and try again.");
    expect(button("Import 1 row")).toBeEnabled();
  });

  it("does not start when the portfolio has no room for all rows", async () => {
    const full = Array.from({ length: 999 }, () => holdingFor({ product_id: 9999 } as NewHoldingInput));
    const { onImport } = open({ holdings: full });
    await preview(SPARKS, RIVALS);
    await press("Import 2 rows");
    expect(screen.getByRole("alert")).toHaveTextContent("Your portfolio can hold 1,000 holdings and has room for 1 more. Untick 1 row to go on.");
    expect(onImport).not.toHaveBeenCalled();
  });

  it("counts while it runs", async () => {
    const { onImport } = open();
    let finish!: () => void;
    onImport.mockImplementationOnce((rows, onAnswer) => {
      onAnswer([{ index: 0, status: "imported" }]);
      return new Promise((resolve) => {
        finish = () => {
          onAnswer([{ index: 1, status: "imported" }]);
          resolve(null);
        };
      });
    });
    await preview(SPARKS, RIVALS);
    await press("Import 2 rows");
    expect(screen.getByText("Importing 1 of 2…")).toBeInTheDocument();
    await act(async () => finish());
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();
  });
});
