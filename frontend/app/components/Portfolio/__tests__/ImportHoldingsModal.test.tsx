import { TextDecoder } from "node:util";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { HoldingWithProduct, NewHoldingInput } from "../types";

jest.mock("../../../lib/portfolio", () => ({
  ...jest.requireActual("../../../lib/portfolio"),
  getAllProducts: jest.fn(),
  searchProducts: jest.fn(),
}));
jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn().mockResolvedValue(null),
}));
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { CURRENCY_STORAGE_KEY } from "../../../context/CurrencyContext";
import { fetchLatestExchangeRateClient } from "../../../lib/exchangeRate";
import { getAllProducts, searchProducts } from "../../../lib/portfolio";
import { PortfolioApiError } from "../../../lib/portfolioApi";
import type { ImportRowResult } from "../../../lib/portfolioInput";
import { ScriptNotLoadedError } from "../../../lib/scriptNotLoaded";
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

type Send = (rows: NewHoldingInput[], onAnswer: Parameters<SendRows>[2]) => ReturnType<SendRows>;
const allSaved: Send = async (rows, onAnswer) => {
  onAnswer(rows.map((_, index): ImportRowResult => ({ index, status: "imported" })));
  return null;
};

/** The dialog in a page that keeps the holdings, as the dashboard does. */
function open({ currency = "CAD" as "USD" | "CAD", rate = 1.4 as number | null, holdings = [] as HoldingWithProduct[], outdated = false } = {}) {
  const onImport = jest.fn(allSaved);
  let latest = holdings;
  const refresh = jest.fn(() => setHoldings(latest));
  // The database can hold something else by then: `saveElsewhere`. Null: no answer.
  const check = jest.fn(async (): Promise<HoldingWithProduct[] | null> => latest);
  /** Why the visitor who left the page is told that nothing was sent. */
  const reasons: string[] = [];
  const importHoldings: SendRows = async (_total, choose, onAnswer) => {
    const now = await check();
    if (now === null) return new PortfolioApiError("not checked", 0);
    setHoldings(now);
    const rows = choose(now);
    if (typeof rows !== "string") return rows.length > 0 ? onImport(rows, onAnswer) : null;
    reasons.push(rows);
    return new PortfolioApiError(rows, 0);
  };
  const onClose = jest.fn();
  const onHide = jest.fn();
  let setHoldings!: (holdings: HoldingWithProduct[]) => void;
  function Page() {
    const [current, set] = useState(holdings);
    const [isOpen, setIsOpen] = useState(true);
    setHoldings = set;
    onHide.mockImplementation(() => setIsOpen(false));
    return <ImportHoldingsModal isOpen={isOpen} onHide={onHide} onShow={() => setIsOpen(true)} onClose={onClose} holdings={current} outdated={outdated} refresh={refresh} onImport={importHoldings} />;
  }
  const { unmount } = render(<Page />, { wrapper: currencyWrapper(currency, rate) });
  return {
    unmount,
    onImport, refresh, check, reasons, onClose, onHide,
    setHoldings: (next: HoldingWithProduct[]) => {
      latest = next;
      act(() => setHoldings(next));
    },
    saveElsewhere: (next: HoldingWithProduct[]) => void (latest = next),
  };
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

const figures = () => screen.getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling?.textContent]);
const pressBackdrop = () => {
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
};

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

  it("offers a reload when the script for the product list is gone, and only for that", async () => {
    (getAllProducts as jest.Mock).mockRejectedValue(new ScriptNotLoadedError(new Error("ChunkLoadError"), true));
    open();
    await preview({});
    expect(screen.getByRole("alert")).toHaveTextContent("Reload the page, then add your file again.");
    expect(button("Reload the page")).toBeInTheDocument();
    await paste("a,b\nc,d");
    expect(screen.queryByRole("button", { name: "Reload the page" })).toBeNull();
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
    await upload(new File([], "export.csv", { type: "text/csv" }), Uint8Array.from("%PDF-1.7", (char) => char.charCodeAt(0)));
    expect(screen.getByRole("alert")).toHaveTextContent(/This is not a CSV file/);
  });

  it.each([
    ["collectr.csv", "text/comma-separated-values"],
    ["collectr", "application/octet-stream"],
  ])("lets an Android phone choose %s, which it calls %s, and reads it", async (name, type) => {
    open();
    const [picker] = document.querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(picker.accept.split(",")).toContain(type);
    await upload(new File([], name, { type }), Uint8Array.from(collectrCsv(SPARKS), (char) => char.charCodeAt(0)));
    expect(box("Surging Sparks Booster Box")).toBeChecked();
  });

  it("names the row with an open quotation mark instead of showing the rows before it", async () => {
    open();
    await paste(collectrCsv(SPARKS, { ...RIVALS, notes: "opened" }, SPARKS, SPARKS).replace("opened", '"opened'));
    expect(screen.getByRole("alert")).toHaveTextContent(
      `Row 3 has a quotation mark (") that is never closed, so we can't read the file from there on. Correct that row or export the file again, then upload it.`
    );
    expect(screen.queryByRole("button", { name: /^Import/ })).toBeNull();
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
    // Nothing says yet that 300 is the cost of one box.
    expect(box("Surging Sparks Booster Box")).not.toBeChecked();
    fireEvent.click(box("Surging Sparks Booster Box"));
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ product_id: productId("SSP", "booster_box"), quantity: 6, purchase_price_native: 300 }]);
  });

  it("ticks a row whose version was the question, and the focus stays on it", async () => {
    open();
    await preview({ ...SPARKS, set: "Chilling Reign", name: "Chilling Reign Elite Trainer Box" });
    const [suggestion] = screen.getAllByRole("button", { name: /^Use Chilling Reign Elite Trainer Box/ });
    await act(async () => { fireEvent.click(suggestion); });
    const tick = box(/^Chilling Reign Elite Trainer Box/);
    expect(tick).toBeChecked();
    await waitFor(() => expect(tick).toHaveFocus());
  });

  it.each([
    ["Booster Box Case", /reads like a case or several units/],
    ["Booster Box x 2", /also says "x 2"/],
    ["Booster Box Half Case", /part of a unit/],
  ])("does not take %s for one box at that price once the product is chosen", async (name, warning) => {
    const { onImport } = open();
    await preview({ ...SPARKS, name: `Surging Sparks ${name}`, cost: "1800" });
    await press(/^Use Surging Sparks Booster Box/);
    expect(screen.getByText(warning)).toBeInTheDocument();
    expect(button("Import 0 rows")).toBeDisabled();
    await waitFor(() => expect(screen.getByLabelText("Quantity")).toHaveFocus());
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "6" } });
    // 6 x 1800 would be worse.
    expect(button("Import 0 rows")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "300" } });
    expect(screen.queryByText(warning)).toBeNull();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ quantity: 6, purchase_price_native: 300 }]);
  });

  it("keeps the tick of such a row while it is corrected, but not for another product", async () => {
    open();
    await preview({ ...SPARKS, name: "Surging Sparks Booster Box Case", quantity: "6" });
    await press(/^Use Surging Sparks Booster Box/);
    fireEvent.click(box("Surging Sparks Booster Box"));
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "" } });
    expect(button("Import 0 rows")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "300" } });
    expect(button("Import 1 row")).toBeEnabled();
    fireEvent.click(button(/^Clear selected product/));
    await press("Close (Surging Sparks Booster Box Case, row 2)");
    await press(/^Use Surging Sparks Booster Box/);
    expect(button("Import 0 rows")).toBeDisabled();
  });

  it("reads a cost typed the French way", async () => {
    const { onImport } = open();
    await preview({ ...SPARKS, cost: "" });
    await press(/^Change/);
    const cost = screen.getByLabelText("Cost Each (CAD)");
    fireEvent.change(cost, { target: { value: "US$129" } });
    expect(box("Surging Sparks Booster Box")).toBeDisabled();
    expect(screen.getByText(/The costs of this file are in CAD/)).toBeInTheDocument();
    fireEvent.change(cost, { target: { value: "1 129,99" } });
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 1129.99 }]);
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

  it("starts with the currency the visitor chose while there is no rate, and keeps it when the rate comes", async () => {
    let rateArrives!: (rate: { rate: number; date: string }) => void;
    (fetchLatestExchangeRateClient as jest.Mock).mockReturnValueOnce(new Promise((resolve) => { rateArrives = resolve; }));
    const { onImport } = open({ rate: null });
    await preview(SPARKS);
    expect(screen.getByLabelText("Canadian dollars (CAD)")).toBeChecked();
    expect(screen.getByText("1 × C$400.00, bought Jun 8, 2025")).toBeInTheDocument();
    await act(async () => rateArrives({ rate: 1.4, date: "2025-06-08" }));
    expect(screen.getByLabelText("Canadian dollars (CAD)")).toBeChecked();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_currency: "CAD", purchase_price_native: 400 }]);
  });

  it("does not change its currency when another tab switches the site's", async () => {
    open();
    await preview(SPARKS);
    window.localStorage.setItem(CURRENCY_STORAGE_KEY, "USD");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: CURRENCY_STORAGE_KEY })));
    expect(screen.getByLabelText("Canadian dollars (CAD)")).toBeChecked();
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

  it("asks about a cost of 0 as well, which Collectr writes when nobody typed one", async () => {
    const { onImport } = open();
    await preview(SPARKS, { ...RIVALS, cost: "0.0000" });
    expect(button("Import 1 row")).toBeEnabled();
    expect(screen.getByText(/The file says the cost is 0/)).toBeInTheDocument();
    const choice = within(screen.getByRole("group", { name: "1 row has no cost, or a cost of 0. Save it with" }));
    fireEvent.click(choice.getByLabelText("today's market price"));
    expect(screen.getByText("The file has no cost for it, so it gets today's market price.")).toBeInTheDocument();
    fireEvent.click(choice.getByLabelText("a cost of 0"));
    await press("Import 2 rows");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 400 }, { purchase_price_native: 0 }]);
  });

  describe("when today's market price is chosen and there is none", () => {
    const withPrices = (price: (p: (typeof REAL_CATALOGUE)[number]) => number | null) =>
      (getAllProducts as jest.Mock).mockResolvedValue(REAL_CATALOGUE.map((p) => ({ ...p, usd_price: price(p) })));
    const choice = () => within(screen.getByRole("group", { name: /no cost, or a cost of 0/ }));
    const chooseMarket = () => fireEvent.click(choice().getByLabelText("today's market price"));

    it("says so in the row and under the choice", async () => {
      const box = productId("SSP", "booster_box");
      withPrices(({ id, usd_price }) => (id === box ? null : usd_price));
      open();
      await preview({ ...SPARKS, cost: "0" }, { ...RIVALS, cost: "" });
      expect(screen.queryByText(/no current price/)).toBeNull();
      chooseMarket();
      expect(button("Import 1 row")).toBeEnabled();
      const row = rowOf("Surging Sparks Booster Box");
      expect(row.getByText("We have no current price for this product. Enter what you paid for one, or 0 for a gift.")).toBeInTheDocument();
      expect(choice().getByText("1 row is still without a cost, because we have no current price for the product. Enter what you paid there.")).toBeInTheDocument();
      fireEvent.click(row.getByRole("button", { name: /^Change/ }));
      fireEvent.change(row.getByLabelText("Cost Each (CAD)"), { target: { value: "150" } });
      expect(button("Import 2 rows")).toBeEnabled();
      expect(screen.queryByText(/no current price/)).toBeNull();
    });

    it("says that the prices could not be loaded, and how to try again", async () => {
      withPrices(() => null);
      open();
      await preview({ ...SPARKS, cost: "0" }, { ...RIVALS, cost: "" }, { ...SPARKS, name: "Surging Sparks Booster Box Case", cost: "0" });
      expect(screen.getAllByText("Price not loaded").length).toBeGreaterThan(0);
      expect(screen.queryByText("No price available")).toBeNull();
      chooseMarket();
      expect(choice().getByText(/^Today's prices could not be loaded\. To try again, press Back and load the file again\./)).toBeInTheDocument();
      expect(screen.getAllByText("Today's price could not be loaded. Enter what you paid for one, or 0 for a gift.")).toHaveLength(3);
      expect(screen.queryByText(/no current price/)).toBeNull();
      // The way back works.
      withPrices(({ usd_price }) => usd_price);
      await press("Back");
      await press("Process CSV");
      chooseMarket();
      expect(button("Import 2 rows")).toBeEnabled();
    });

    it("says that the exchange rate is missing for a file in CAD, but not in USD", async () => {
      open({ rate: null });
      await preview({ ...SPARKS, cost: "" });
      fireEvent.click(screen.getByLabelText("Canadian dollars (CAD)"));
      chooseMarket();
      expect(choice().getByText(/^We have no exchange rate right now, so we can't give today's prices in CAD\./)).toBeInTheDocument();
      expect(screen.getByText("We have no exchange rate for today's price in CAD. Enter what you paid for one, or 0 for a gift.")).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText("US dollars (USD)"));
      expect(screen.queryByText(/no exchange rate/)).toBeNull();
      expect(button("Import 1 row")).toBeEnabled();
    });
  });

  it("applies the chosen cost to a row whose product is still open, or says that it will", async () => {
    open();
    await preview({ ...SPARKS, set: "Chilling Reign", name: "Chilling Reign Elite Trainer Box", cost: "0" });
    fireEvent.click(screen.getByLabelText("today's market price"));
    expect(screen.getByText("The file has no cost for it. It gets today's market price once you choose the product.")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("a cost of 0"));
    expect(screen.getByText("The file has no cost for it, so it gets 0.")).toBeInTheDocument();
    expect(screen.queryByText(/Enter what you paid for one/)).toBeNull();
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

  it("counts Pokémon products in another language apart from other games", async () => {
    open();
    await preview(SPARKS, { ...SPARKS, category: "Pokemon Japan" }, { name: "Mew", number: "1", category: "Pokemon Japan" }, { category: "Lorcana" });
    expect(
      screen.getByText(
        "Not listed: 1 single card, 1 Pokémon product in another language and 1 product of another game. Pokéfin only tracks sealed Pokémon products in English."
      )
    ).toBeInTheDocument();
  });

  it("unticks and ticks all rows, and shows a long list in parts", async () => {
    // By role, each of these searches the 500 controls of the list for seconds on a busy machine.
    const boxes = () => document.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]');
    const pressText = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)); });
    open();
    await preview(...Array.from({ length: 60 }, (_, i) => ({ ...SPARKS, cost: String(i + 1) })));
    expect(boxes()).toHaveLength(50);
    await pressText("Show 10 more of 60");
    expect(boxes()).toHaveLength(60);
    // The button is gone. Its focus is on the first of the new rows.
    expect(boxes()[50]).toHaveFocus();
    await pressText("Untick all");
    expect(screen.getByText("Import 0 rows")).toBeDisabled();
    expect([...boxes()].filter((it) => it.checked)).toHaveLength(0);
    await pressText("Tick all");
    expect(screen.getByText("Import 60 rows")).toBeEnabled();
    expect([...boxes()].filter((it) => it.checked)).toHaveLength(60);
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

  it("adds only the new purchase when the cost of the old row was typed", async () => {
    const typed = holdingFor({
      product_id: productId("SSP", "booster_box"), quantity: 1, purchase_currency: "CAD", purchase_price_native: 250,
      purchase_date: "2025-06-08", notes: "Imported from Collectr",
    } as NewHoldingInput);
    const { onImport } = open({ holdings: [typed] });
    await preview({ ...SPARKS, cost: "0" }, { ...SPARKS, cost: "310", date: "2025-08-01" });
    expect(screen.getByText("It seems to be in your portfolio already. In that case, leave this row as it is.")).toBeInTheDocument();
    expect(screen.queryByText(/with another quantity or cost/)).not.toBeInTheDocument();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 310, purchase_date: "2025-08-01" }]);
  });

  const typedByHand = (change: Partial<NewHoldingInput> = {}) =>
    holdingFor({
      product_id: productId("SSP", "booster_box"), quantity: 1234, purchase_currency: "CAD", purchase_price_native: 250,
      purchase_date: "2025-06-08", notes: "my shelf", ...change,
    } as NewHoldingInput);

  it("is recognised in a holding that was typed in or whose note was changed", async () => {
    open({ holdings: [typedByHand()] });
    await preview({ ...SPARKS, cost: "300", date: "2025-06-08" });
    expect(box("Surging Sparks Booster Box")).not.toBeChecked();
    expect(
      screen.getByText(
        "This product, bought on the same day, is in your portfolio already with another quantity or cost. Tick this row to add it as well, or change the holding in your portfolio instead."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/You already have/)).not.toBeInTheDocument();
  });

  it.each(["my shelf", "Imported from Collectr"])("is not added twice when only its purchase date was corrected (%s)", async (notes) => {
    open({ holdings: [typedByHand({ quantity: 1, notes })] });
    await preview({ ...SPARKS, cost: "250", date: "2025-06-10" }, RIVALS);
    expect(box("Surging Sparks Booster Box")).not.toBeChecked();
    expect(
      screen.getByText(
        "This product is in your portfolio already with another purchase date. Tick this row to add it as well, or change the holding in your portfolio instead."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("1 row seems to be in your portfolio already, so it is not ticked.")).toBeInTheDocument();
    expect(screen.queryByText(/You already have/)).not.toBeInTheDocument();
    expect(button("Import 1 row")).toBeEnabled();
  });

  it("adds a second purchase, and says how many there are", async () => {
    open({ holdings: [typedByHand()] });
    await preview({ ...SPARKS, date: "2025-08-01" });
    expect(box("Surging Sparks Booster Box")).toBeChecked();
    expect(
      screen.getByText("You already have 1,234 of these in your portfolio. Add this row only if it is another purchase.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/not ticked/)).not.toBeInTheDocument();
  });

  it("ticks the rows of the other portfolio once the imported one is switched off", async () => {
    const main = { ...SPARKS, portfolio: "Main" };
    const vault = { ...SPARKS, cost: "310", quantity: "6", date: "2025-08-01", portfolio: "Vault" };
    const imported = typedByHand({ quantity: 1, purchase_price_native: 400, notes: "Imported from Collectr" });
    const { onImport } = open({ holdings: [imported] });
    await preview(main, vault);
    expect(button("Import 1 row")).toBeEnabled();
    fireEvent.click(box("Main (1)"));
    expect(screen.queryByText(/in your portfolio already/)).toBeNull();
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ quantity: 6, purchase_price_native: 310 }]);
  });

  it("names the product that is there when it was corrected at the first import", async () => {
    const etb = { ...SPARKS, name: "Surging Sparks Elite Trainer Box", quantity: "1234", cost: "250" };
    const center = REAL_CATALOGUE.find((p) => p.sets?.code === "SSP" && p.product_types?.name === "pokemon_center_etb")!;
    open({ holdings: [{ ...typedByHand({ product_id: center.id }), products: center as unknown as HoldingWithProduct["products"] }] });
    await preview(etb, RIVALS);
    expect(box("Surging Sparks Elite Trainer Box")).not.toBeChecked();
    expect(
      screen.getByText(
        "You already have 1,234 × Surging Sparks Pokemon Center Exclusive Elite Trainer Box, bought on the same day at the same cost. Tick this row only if it is another purchase."
      )
    ).toBeInTheDocument();
    expect(button("Import 1 row")).toBeEnabled();
    fireEvent.click(box("Surging Sparks Elite Trainer Box"));
    expect(button("Import 2 rows")).toBeEnabled();
  });

  it("does not say that a row is not ticked when it is", async () => {
    open({ holdings: [typedByHand({ quantity: 1 })] });
    await preview({ ...SPARKS, cost: "250" }, { ...SPARKS, cost: "300", quantity: "2" });
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Surging Sparks Booster Box" })[0]);
    expect(screen.queryByText(/not ticked/)).toBeNull();
  });

  it("says so when the holdings could not be checked", async () => {
    open({ outdated: true });
    await preview(SPARKS);
    expect(screen.getByText(/We couldn't check your latest holdings/)).toBeInTheDocument();
  });
});

describe("rows that were saved elsewhere since the file was loaded", () => {
  const holdingOf = (fields: Fields, id: number) => ({
    ...holdingFor({
      product_id: productId(fields === RIVALS ? "DRI" : "SSP", "booster_box"), quantity: Number(fields.quantity), purchase_currency: "CAD",
      purchase_price_native: Number(fields.cost), purchase_date: "2025-06-08",
    } as NewHoldingInput),
    id,
  });

  it("are not sent, but shown and unticked, also after Tick all", async () => {
    const { onImport, reasons, saveElsewhere } = open();
    await preview(SPARKS, RIVALS);
    await press("Untick all");
    await press("Tick all");
    saveElsewhere([holdingOf(SPARKS, 1)]);
    await press("Import 2 rows");
    expect(onImport).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "1 row is in your portfolio by now, so it is not ticked any more and nothing was sent. See the remarks in the list, then import the rest."
    );
    expect(reasons).toEqual(["1 row is in your portfolio by now, so nothing was sent."]);
    expect(box("Surging Sparks Booster Box")).not.toBeChecked();
    expect(rowOf("Surging Sparks Booster Box").getByText("Already in your portfolio. Tick it to add it a second time.")).toBeInTheDocument();
    // The second press sends the rest.
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 100 }]);
  });

  it("lose a tick from before the list knew of them, but not one from after", async () => {
    const { onImport, setHoldings } = open();
    await preview(SPARKS, RIVALS);
    await press("Untick all");
    await press("Tick all");
    fireEvent.click(box("Destined Rivals Booster Box"));
    // The visitor comes back to this tab, and the page loads the holdings again.
    setHoldings([holdingOf(SPARKS, 1)]);
    expect(screen.getByText("1 row seems to be in your portfolio already, so it is not ticked.")).toBeInTheDocument();
    expect(button("Import 0 rows")).toBeDisabled();
    fireEvent.click(box("Surging Sparks Booster Box"));
    setHoldings([holdingOf(SPARKS, 1), { ...holdingOf(RIVALS, 2), quantity: 9 }]);
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 400 }]);
  });

  it("can be all of them", async () => {
    const { onImport, saveElsewhere } = open();
    await preview(SPARKS, RIVALS);
    saveElsewhere([holdingOf(SPARKS, 1), holdingOf(RIVALS, 2)]);
    await press("Import 2 rows");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "2 rows are in your portfolio by now, so they are not ticked any more and nothing was sent. There is nothing left to import."
    );
    expect(button("Import 0 rows")).toBeDisabled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it("are sent when the visitor ticks them all the same", async () => {
    const { onImport, saveElsewhere } = open();
    await preview(SPARKS);
    saveElsewhere([holdingOf(SPARKS, 1)]);
    await press("Import 1 row");
    fireEvent.click(box("Surging Sparks Booster Box"));
    await press("Import 1 row");
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 400 }]);
  });

  it("that turn out to be this dialog's own are not sent again, and the rest is", async () => {
    const { onImport, saveElsewhere } = open();
    onImport.mockResolvedValueOnce(new PortfolioApiError("offline", 0, "unclear"));
    await preview(SPARKS, RIVALS);
    await press("Import 2 rows");
    saveElsewhere([{ ...holdingFor(onImport.mock.calls[0][0][0]), id: 1 }]);
    await press("Import 2 rows");
    expect(onImport.mock.calls[1][0]).toEqual([onImport.mock.calls[0][0][1]]);
    expect(figures()).toEqual([["Imported", "2"], ["Skipped", "0"], ["Failed", "0"]]);
  });

  it("nothing is sent while nobody can say, and Try again asks once more", async () => {
    const { onImport, check } = open();
    await preview(SPARKS);
    let answer!: (holdings: HoldingWithProduct[] | null) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    button("Import 1 row").focus();
    await press("Import 1 row");
    expect(button("Checking your portfolio…")).toBeDisabled();
    expect(button("Back")).toBeDisabled();
    expect(box("Surging Sparks Booster Box").closest("[inert]")).not.toBeNull();
    pressBackdrop();
    await act(async () => answer(null));
    expect(onImport).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't check your portfolio for rows you already have, so your rows were not sent. Check your connection, then try again in a moment."
    );
    expect(box("Surging Sparks Booster Box").closest("[inert]")).toBeNull();
    await press("Try again");
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();
  });

  it("are checked behind the page when the dialog is closed meanwhile, and its notice says how that ended", async () => {
    const { onImport, check, onClose } = open();
    await preview(SPARKS);
    let answer!: (holdings: HoldingWithProduct[] | null) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await press("Import 1 row");
    await press("Close");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your portfolio… Keep this page open until the import is done.");
    expect(screen.queryByRole("button", { name: "Close this message" })).toBeNull();
    await act(async () => answer(null));
    expect(screen.getByRole("status")).toHaveTextContent(/^We couldn't check your portfolio/);
    expect(onImport).not.toHaveBeenCalled();
    await press("See the rows of the import");
    await press("Try again");
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("are looked for, and the rest is sent, also when the visitor has left the page by then", async () => {
    const { onImport, check, unmount } = open();
    await preview(SPARKS, RIVALS);
    let answer!: (holdings: HoldingWithProduct[]) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await press("Import 2 rows");
    unmount();
    await act(async () => answer([]));
    expect(onImport.mock.calls[0][0]).toMatchObject([{ purchase_price_native: 400 }, { purchase_price_native: 100 }]);
  });
});

describe("leaving the list", () => {
  const typeCost = async (value = "250") => {
    await press(/^Change/);
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value } });
  };
  const ways: Array<[string, () => unknown]> = [
    ["Back", () => press("Back")],
    ["the X", () => press("Close")],
    ["Escape", () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Import from Collectr" }), { key: "Escape" })],
    ["a click beside the dialog", pressBackdrop],
  ];
  const question = () => screen.queryByRole("dialog", { name: "Discard these changes?" });

  it.each(ways)("with %s asks before corrections are lost", async (way, leave) => {
    const { onClose } = open();
    await preview({ ...SPARKS, cost: "0" });
    await typeCost();
    await leave();
    expect(question()).toBeInTheDocument();
    await press("Back to the list");
    expect(question()).toBeNull();
    expect(screen.getByLabelText("Cost Each (CAD)")).toHaveValue("250");
    expect(button("Import 1 row")).toBeEnabled();

    await leave();
    await press("Discard changes");
    expect(question()).toBeNull();
    if (way === "Back") {
      expect(onClose).not.toHaveBeenCalled();
      expect(textarea()).toBeInTheDocument();
      await press("Process CSV");
      expect(button("Import 0 rows")).toBeDisabled();
    } else expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(ways)("with %s does not ask when nothing was changed", async (way, leave) => {
    const { onClose } = open();
    await preview(SPARKS, RIVALS);
    // Changed, and changed back.
    fireEvent.click(box("Surging Sparks Booster Box"));
    fireEvent.click(box("Surging Sparks Booster Box"));
    await leave();
    expect(question()).toBeNull();
    if (way === "Back") expect(textarea()).toBeInTheDocument();
    else expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Back to the list", () => press("Back to the list")],
    ["Escape", () => fireEvent.keyDown(question()!, { key: "Escape" })],
  ])("from the notice on the page opens the list again with %s", async (_way, stay) => {
    const { onClose, check } = open();
    await preview({ ...SPARKS, cost: "0" });
    await typeCost();
    let answer!: (holdings: HoldingWithProduct[] | null) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await press("Import 1 row");
    await press("Close");
    await act(async () => answer(null));
    await press("Close this message");
    expect(screen.getAllByRole("dialog")).toEqual([question()]);
    await stay();
    expect(question()).toBeNull();
    expect(screen.getByRole("dialog", { name: "Import from Collectr" })).toBeInTheDocument();
    expect(screen.getByLabelText("Cost Each (CAD)")).toHaveValue("250");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("asks about a chosen product and about changed ticks too", async () => {
    open();
    await preview(SPARKS, { ...SPARKS, name: "Surging Sparks Booster Box Case" });
    await press(/^Use Surging Sparks Booster Box/);
    await press("Back");
    await press("Discard changes");
    await press("Process CSV");
    fireEvent.click(box("Surging Sparks Booster Box"));
    await press("Back");
    expect(question()).toBeInTheDocument();
  });

  it("asks about a correction in a portfolio that was switched off since", async () => {
    const { onClose } = open();
    await preview({ ...SPARKS, cost: "0", portfolio: "Main" }, { ...RIVALS, portfolio: "Vault" });
    await press(/^Change \(Surging/);
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "250" } });
    fireEvent.click(box("Main (1)"));
    await press("Back");
    expect(question()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not ask about rows that are imported", async () => {
    const { onImport } = open();
    onImport.mockImplementationOnce(async (_rows, onAnswer) => {
      onAnswer([{ index: 0, status: "imported" }, { index: 1, status: "error", error: "No" }]);
      return null;
    });
    await preview({ ...SPARKS, cost: "0" }, RIVALS);
    await press(/^Change \(Surging/);
    fireEvent.change(screen.getByLabelText("Cost Each (CAD)"), { target: { value: "250" } });
    await press("Import 2 rows");
    await press("Back to the list");
    await press("Back");
    expect(question()).toBeNull();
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
    expect(figures()).toEqual([["Imported", "1"], ["Skipped", "1"], ["Failed", "1"]]);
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

  it("counts the rows that arrived although the answer got lost", async () => {
    const { onImport, setHoldings } = open();
    onImport.mockImplementationOnce(async (_rows, onAnswer) => {
      onAnswer([{ index: 0, status: "imported" }]);
      return new PortfolioApiError("offline", 0, "unclear");
    });
    await preview(SPARKS, RIVALS, { ...RIVALS, cost: "7" });
    await press("Import 3 rows");
    const sent = onImport.mock.calls[0][0];
    const holdings = sent.map((row, i) => ({ ...holdingFor(row), id: i + 1 }));
    setHoldings(holdings.slice(0, 2));
    expect(screen.getAllByText("Imported")).toHaveLength(2);
    expect(screen.queryByText(/to be in your portfolio already/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/^2 of 3 rows are in your portfolio now/);
    // All of them: there is nothing left to do.
    setHoldings(holdings);
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();
    expect(figures()).toEqual([["Imported", "3"], ["Skipped", "0"], ["Failed", "0"]]);
  });

  it("does not take a holding from before for a row that did not arrive", async () => {
    const [row] = [{ product_id: productId("SSP", "booster_box"), quantity: 1, purchase_currency: "CAD", purchase_price_native: 400, purchase_date: "2025-06-08" }];
    const old = { ...holdingFor(row as unknown as NewHoldingInput), id: 7 };
    const { onImport, setHoldings } = open({ holdings: [old] });
    onImport.mockResolvedValueOnce(new PortfolioApiError("offline", 0, "unclear"));
    await preview(SPARKS);
    fireEvent.click(box("Surging Sparks Booster Box"));
    await press("Import 1 row");
    setHoldings([{ ...old }]);
    expect(screen.queryByText("Imported")).toBeNull();
    expect(box("Surging Sparks Booster Box")).not.toBeChecked();
    setHoldings([old, { ...old, id: 8 }]);
    expect(screen.getByRole("heading", { name: "Import complete" })).toBeInTheDocument();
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
    const { onImport, reasons } = open({ holdings: full });
    await preview(SPARKS, RIVALS);
    await press("Import 2 rows");
    expect(screen.getByRole("alert")).toHaveTextContent("Your portfolio can hold 1,000 holdings and has room for 1 more. Untick 1 row to go on.");
    expect(reasons).toEqual(["Your portfolio can hold 1,000 holdings and has room for 1 more."]);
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

  /** An import that waits until it is told how it ends. */
  async function startSlow(...rows: Fields[]) {
    const page = open();
    let end!: (results: ImportRowResult[], problem?: PortfolioApiError) => Promise<void>;
    page.onImport.mockImplementationOnce(
      (_rows, onAnswer) =>
        new Promise((resolve) => {
          end = (results, problem) =>
            act(async () => {
              onAnswer(results);
              resolve(problem ?? null);
            });
        })
    );
    await preview(...rows);
    await press(`Import ${rows.length} ${rows.length === 1 ? "row" : "rows"}`);
    return { ...page, end };
  }

  it("is not closed by the second click of a double-click", async () => {
    const { onClose, onHide, end } = await startSlow(SPARKS);
    pressBackdrop();
    expect(onHide).not.toHaveBeenCalled();
    await end([{ index: 0, status: "error", error: "No" }]);
    pressBackdrop();
    fireEvent.click(button("Done"), { detail: 2 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button("Done"), { detail: 1 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ends with a failed row", [{ index: 0, status: "imported" }, { index: 1, status: "error", error: "No" }], undefined, "1 of 2 rows were imported. 1 failed.", "Some rows were not imported"],
    ["is refused half way", [{ index: 0, status: "imported" }], new PortfolioApiError("Too many requests.", 429), "1 of 2 rows are in your portfolio now. The rest was not imported: Too many requests.", "Matched (2)"],
  ] as const)("that %s says so on the page after its dialog was closed", async (_how, results, problem, text, heading) => {
    const { onClose, end } = await startSlow(SPARKS, RIVALS);
    await press("Close");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Importing 0 of 2… Keep this page open until it is done.");
    await end([...results], problem);
    expect(screen.getByRole("status")).toHaveTextContent(text);
    expect(onClose).not.toHaveBeenCalled();
    await press("See the rows of the import");
    expect(within(screen.getByRole("dialog")).getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("that ends well after its dialog was closed says so too", async () => {
    const { onClose, end } = await startSlow(SPARKS);
    await press("Close");
    await end([{ index: 0, status: "imported" }]);
    expect(screen.getByRole("status")).toHaveTextContent("Import complete. 1 holding added to your portfolio.");
    await press("Close this message");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
