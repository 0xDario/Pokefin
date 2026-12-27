import { TextDecoder } from "node:util";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import UploadPrivacy from "../UploadPrivacy";
import { resetSellerSessionForTests } from "../sellerSession";
import { fetchMarketProductsClient } from "../../lib/clientMarketData";
import { currencyWrapper } from "../../lib/testing/currency";
import { CATALOGUE, marketProduct } from "../testing/catalogue";

// The server supplies the catalog, so the browser must not fetch it. Mocked so
// the Supabase client is never constructed under jsdom.
jest.mock("../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn().mockResolvedValue(null),
}));
jest.mock("../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
}));
jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));
let mockAuth: { user: { id: string } | null; sessionStatus: string } = { user: null, sessionStatus: "anonymous" };
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: jest.fn() }) }));

// Every browser has it; jsdom does not.
Object.assign(globalThis, { TextDecoder });

const MARKET = [
  { ...marketProduct(101, "DRI", "booster_box", 100), sku: "SKU-A" },
  { ...marketProduct(102, "DRI", "booster_bundle", 50), sku: "SKU-B" },
  { ...marketProduct(103, "PAR", "etb", 40, "Roaring Moon"), sku: "SKU-C" },
  { ...marketProduct(104, "PAR", "etb", 60, "Iron Valiant"), sku: "SKU-D" },
  { ...marketProduct(105, "JTG", "booster_box", null), sku: "SKU-E" },
];

const HEADER = "Handle,Title,Variant SKU,Variant Price,Cost per item";
const CSV = [
  HEADER,
  'a,"Alpha Box, sealed",SKU-A,160,120',
  "b,Beta Bundle,SKU-B,60,",
  "c,Not in catalog,SKU-Z,10,5",
].join("\n");

beforeEach(() => {
  resetSellerSessionForTests();
  mockAuth = { user: null, sessionStatus: "anonymous" };
});

async function choose(text: string, name = "products_export.csv") {
  const bytes = new Uint8Array(Buffer.from(text));
  const file = new File([bytes], name, { type: "text/csv" });
  // jsdom's File has no arrayBuffer().
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes.buffer) });
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/^Upload Shopify CSV/), { target: { files: [file] } });
  });
}

/** The page inside the part of the root layout that belongs to it. */
const Site = ({ page = "compare" }: { page?: string }) => (
  <>
    <UploadPrivacy />
    {page === "compare" && <CompareDashboard initialMarketProducts={MARKET} />}
  </>
);

async function upload(csv: string, wrapper = currencyWrapper("CAD", 1.5)) {
  const view = render(<Site />, { wrapper });
  await choose(csv);
  return view;
}

const openTab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const tile = (label: string) => screen.getByText(label).parentElement as HTMLElement;
const search = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value } });

describe("CompareDashboard tables", () => {
  it("renders exactly one table, the price comparison, after an upload", async () => {
    await upload(CSV);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    const table = screen.getByRole("table", { name: /compared with market prices/i });
    // SKU-Z is not in the market catalog.
    expect(within(table).queryByText("SKU-Z")).toBeNull();
    // Market CAD = 100 * 1.5.
    expect(within(table).getByText("C$150.00")).toBeInTheDocument();
  });

  it("says what each row was matched to, and how", async () => {
    await upload(`${HEADER}\na,Alpha,SKU-A,160,120\nb,Destined Rivals Booster Bundle,MY-1,60,`);
    const rowOf = (sku: string) => screen.getByText(sku).closest("tr") as HTMLElement;
    expect(rowOf("SKU-A")).toHaveTextContent("Destined Rivals Booster Box, matched by SKU.");
    expect(rowOf("MY-1")).toHaveTextContent("Destined Rivals Booster Bundle, matched by title.");
    // In this tab the file and the choices would be at stake.
    const link = within(rowOf("MY-1")).getByRole("link", { name: "Destined Rivals Booster Bundle (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "/product/102");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("shows every amount in US dollars for a visitor who chose USD", async () => {
    await upload(CSV, currencyWrapper("USD", 1.5));
    const table = await screen.findByRole("table");
    // Store price 160 CAD, market 100 USD.
    expect(within(table).getByText("US$106.67")).toBeInTheDocument();
    expect(within(table).getByText("US$100.00")).toBeInTheDocument();
    expect(within(table).getByText("+US$6.67")).toBeInTheDocument();
    expect(table.textContent).not.toContain("C$");
    // jsdom has no Tailwind, so the class stands for "hidden".
    expect(screen.getByRole("button", { name: /USD column/ })).toHaveClass("invisible");
  });

  it("prints gaps and profits that are the difference of the amounts beside them", async () => {
    // 100, 40 and the market's 150 CAD are US$69.555, 27.822 and 104.333.
    const lines = [[100, 40], [99.99, 33.33], [250.05, 180.1]].map(([price, cost], i) => `${i},Item ${i},SKU-A,${price},${cost}`);
    await upload([HEADER, ...lines].join("\n"), currencyWrapper("USD", 1.4377));
    const amounts = () =>
      within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) =>
        [...(row.textContent ?? "").matchAll(/([-+]?)US\$([\d,]+\.\d\d)/g)].map(([, sign, digits]) =>
          Math.round(Number(`${sign}${digits.replace(",", "")}`) * 100)
        )
      );
    const compared = amounts();
    expect(compared).toHaveLength(3);
    for (const [price, , market, gap] of compared) expect(gap).toBe(price - market);
    openTab(/Shopify margin/);
    for (const [price, cost, profit] of amounts()) expect(profit).toBe(price - cost);
    openTab(/Market margin/);
    for (const [market, cost, profit] of amounts()) expect(profit).toBe(market - cost);
  });

  it("gives a price equal to the one shown the status OK at threshold 0", async () => {
    // The market is 100 x 1.43765 = 143.765, shown as C$143.77.
    await upload(`${HEADER}\na,A,SKU-A,143.77,\nb,B,SKU-B,71.89,`, currencyWrapper("CAD", 1.43765));
    fireEvent.change(screen.getByLabelText("Threshold %"), { target: { value: "0" } });
    expect(screen.getByText("SKU-A").closest("tr")).toHaveTextContent("C$143.77—C$143.77C$0.000.0%OK");
    // The market is C$71.88: a cent counts.
    expect(screen.getByText("SKU-B").closest("tr")).toHaveTextContent("+C$0.010.0%Above");
    expect(tile("Within Threshold")).toHaveTextContent("1");
    expect(tile("Above Threshold")).toHaveTextContent("1");
  });

  it("compares nothing without an exchange rate, and says so", async () => {
    await upload(CSV, currencyWrapper("CAD", null));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("C$160.00")).toBeInTheDocument();
    expect(within(table).getByText("US$100.00")).toBeInTheDocument();
    expect(within(table).getAllByText("N/A")).toHaveLength(2);
    expect(screen.getByText(/could not get the exchange rate/)).toHaveAttribute("role", "status");
    // A zero would say that no price is too low.
    for (const label of ["Below Threshold", "Above Threshold", "Within Threshold"]) {
      expect(tile(label)).toHaveTextContent(`${label}\u2014`);
    }
    expect(tile("Compared")).toHaveTextContent("2");
    expect(tile("Missing Cost")).toHaveTextContent("1");
  });

  it("prints no sign on a gap that rounds to zero", async () => {
    await upload(`${HEADER}\na,A,SKU-A,149.9990,149.9990\nb,B,SKU-B,75.0010,75.0010`);
    expect(screen.getAllByText("C$0.00")).toHaveLength(2);
    expect(screen.getAllByText("0.0%")).toHaveLength(2);
    openTab(/Market margin/);
    expect(screen.getByRole("table").textContent).not.toMatch(/[-+]C\$0\.00|-0\.0%/);
  });

  it("switches tables with the tabs and the arrow keys", async () => {
    await upload(CSV);
    openTab(/Shopify margin/);
    expect(screen.getByRole("table", { name: /Shopify margin/i })).toBeInTheDocument();
    expect(screen.getAllByRole("table")).toHaveLength(1);

    const selected = screen.getByRole("tab", { name: "Shopify margin" });
    expect(selected).toHaveAttribute("aria-selected", "true");
    // Alt with an arrow is Back or Forward: the browser gets the key.
    expect(fireEvent.keyDown(selected, { key: "ArrowRight", altKey: true })).toBe(true);
    expect(selected).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Market margin" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("table", { name: /Market margin/i })).toBeInTheDocument();
  });

  it("keeps each table's sort when switching tabs, and claims no order", async () => {
    await upload(CSV);
    fireEvent.click(screen.getByRole("button", { name: "SKU" }));
    openTab(/Market margin/);
    expect(screen.queryByText(/lowest margin first/)).toBeNull();
    openTab(/Price comparison/);
    expect(screen.getAllByRole("columnheader")[0]).toHaveAttribute("aria-sort", "ascending");
  });

  it("filters rows from the search box", async () => {
    await upload(CSV);
    search("beta");
    await waitFor(() => expect(screen.queryByText("SKU-A")).toBeNull());
    expect(screen.getByText("SKU-B")).toBeInTheDocument();
    // The tiles count every compared row, not only the filtered ones.
    expect(tile("Compared")).toHaveTextContent("2");
  });

  it("says why the table is empty", async () => {
    await upload(`${HEADER}\nc,Not in catalog,SKU-Z,10,`);
    expect(screen.getByText(/^No row is compared yet/)).toBeInTheDocument();
    search("no such product");
    openTab(/Not compared/);
    expect(await screen.findByText("No row fits your search.")).toBeInTheDocument();
  });

  it("draws a long file in parts", async () => {
    const rows = Array.from({ length: 450 }, (_, i) => `h${i},Box ${i},SKU-A,${1000 - i},5`);
    await upload([HEADER, ...rows].join("\n"));
    expect(screen.getAllByRole("row")).toHaveLength(1 + 200);
    // The lowest difference first, although it is last in the file.
    expect(screen.getByText("Box 449")).toBeInTheDocument();
    expect(screen.getByText("Showing 200 of 450 rows")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 200 more" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 200 more" }));
    expect(screen.getAllByRole("row")).toHaveLength(1 + 450);
    expect(screen.queryByText(/^Showing/)).toBeNull();
    // The button is gone, so the keyboard goes on with the first new row.
    expect(screen.getAllByRole("row")[1 + 400]).toHaveFocus();
  });

  it("keeps the rows that were opened for a look at another page, but not for another tab or file", async () => {
    const LONG = [HEADER, ...Array.from({ length: 210 }, (_, i) => `h${i},Box ${i},SKU-A,${1000 - i},5`)].join("\n");
    // Not by role: that takes seconds with this many rows.
    const shown = () => document.querySelectorAll("tbody tr").length;
    const { unmount } = await upload(LONG);
    const more = () => fireEvent.click(screen.getByText("Show 200 more"));
    more();
    unmount();
    render(<Site />, { wrapper: currencyWrapper("CAD", 1.5) });
    expect(shown()).toBe(210);
    fireEvent.click(screen.getByText("Shopify margin"));
    expect(shown()).toBe(200);
    more();
    await choose(LONG);
    expect(shown()).toBe(200);
    more();
    fireEvent.click(screen.getByText("Remove the file"));
    await choose(LONG);
    expect(shown()).toBe(200);
  });
});

describe("rows that are not compared", () => {
  const MIXED = [
    HEADER,
    "a,Alpha,SKU-A,160,120",
    "b,Paradox Rift ETB,X-1,60,30",
    "c,Destined Rivals Booster Box damaged,X-2,60,30",
    "d,Journey Together Booster Box,X-3,250,200",
    "e,Beta,SKU-B,US$5,abc",
    "f,Umbreon VMAX 215/203,X-4,10,5",
  ].join("\n");

  it("accounts for every uploaded row", async () => {
    await upload(MIXED);
    expect(screen.getByText(/We read 6 product rows/).closest("p")).toHaveTextContent(
      "We read 6 product rows: 1 compared, 2 need your check, 1 without a current market price, " +
        "1 without a price we can read, 1 not matched to a product."
    );
    expect(screen.getByText(/could not read the cost in row 6/)).toHaveTextContent('"abc"');
    fireEvent.click(screen.getByRole("button", { name: "See the 5 rows that are not compared" }));
    expect(screen.getByRole("tab", { name: "Not compared (5)" })).toHaveAttribute("aria-selected", "true");
    const reasons = screen.getAllByRole("row").slice(1).map((row) => row.textContent);
    expect(reasons).toHaveLength(5);
    // What the seller can act on comes first, what cannot be matched last.
    expect(reasons[4]).toContain("Umbreon VMAX");
  });

  it.each([[1, "1 needs your check"], [2, "2 need your check"]])("says it right for %i row", async (rows, words) => {
    await upload([HEADER, ...Array.from({ length: rows }, (_, i) => `${i},Paradox Rift ETB,X-${i},60,30`)].join("\n"));
    expect(screen.getByText(/We read/).closest("p")).toHaveTextContent(words);
  });

  it("shows the store's own margin for every row with a price", async () => {
    await upload(MIXED);
    openTab(/Shopify margin/);
    expect(screen.getAllByRole("row")).toHaveLength(1 + 5);
  });

  it("compares a suggestion once the seller agrees", async () => {
    await upload(MIXED);
    openTab(/Not compared/);
    fireEvent.click(screen.getByRole("button", { name: /^Yes, compare it: Destined Rivals Booster Box damaged is/ }));
    openTab(/Price comparison/);
    expect(screen.getByText("X-2").closest("tr")).toHaveTextContent("Destined Rivals Booster Box, chosen by you.");
    expect(tile("Compared")).toHaveTextContent("2");
  });

  it("lets the seller choose between versions, change a match and take the choice back", async () => {
    await upload(MIXED);
    openTab(/Not compared/);
    fireEvent.click(screen.getByRole("button", { name: "Choose product for Paradox Rift ETB" }));
    let dialog = screen.getByRole("dialog", { name: "Choose the product" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Iron Valiant/ }));
    expect(screen.queryByRole("dialog")).toBeNull();

    openTab(/Price comparison/);
    expect(screen.getByText("X-1").closest("tr")).toHaveTextContent("(Iron Valiant), chosen by you.");
    fireEvent.click(screen.getByRole("button", { name: "Change the product for Paradox Rift ETB" }));
    dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Search our catalogue"), { target: { value: "dri bundle" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Destined Rivals Booster Bundle/ }));
    expect(screen.getByText("X-1").closest("tr")).toHaveTextContent("Destined Rivals Booster Bundle, chosen by you.");

    fireEvent.click(screen.getByRole("button", { name: "Change the product for Paradox Rift ETB" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo my choice" }));
    expect(screen.queryByText("X-1")).toBeNull();
    expect(screen.getByRole("tab", { name: "Not compared (5)" })).toBeInTheDocument();
  });

  it("leaves out one of two rows that look the same, not both", async () => {
    await upload([HEADER, "a,Same box,SKU-A,160,120", "a,Same box,SKU-A,150,120"].join("\n"));
    fireEvent.click(screen.getAllByRole("button", { name: "Change the product for Same box" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    expect(screen.getByRole("status")).toHaveTextContent("We read 2 product rows: 1 compared, 1 left out by you.");
  });

  it("can leave a row out", async () => {
    await upload(MIXED);
    fireEvent.click(screen.getByRole("button", { name: "Change the product for Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    openTab(/Not compared/);
    expect(screen.getByText("SKU-A").closest("tr")).toHaveTextContent("You left this row out.");
  });
});

describe("saying yes to many suggestions at once", () => {
  const DOUBTFUL = [
    HEADER,
    "a,Destined Rivals Booster Box damaged,X-1,60,30",
    "b,Destined Rivals Booster Bundle dented,X-2,60,30",
    "c,Paradox Rift ETB Roaring Moon dented,X-3,60,30",
    "d,Destined Rivals Booster Box Case (6 boxes),X-4,2400,2000",
    "e,Destined Rivals Booster Bundle (4),X-5,240,200",
    "f,Destined Rivals Booster Bundle,SKU-A,60,30",
  ].join("\n");

  it("leaves out rows with a warning, and can be undone", async () => {
    await upload(DOUBTFUL);
    openTab(/Not compared/);
    fireEvent.click(screen.getByRole("button", { name: "Say yes to all 3 suggestions" }));
    expect(tile("Compared")).toHaveTextContent("3");
    for (const sku of ["X-4", "X-5", "SKU-A"]) {
      expect(within(screen.getByText(sku).closest("tr") as HTMLElement).getByRole("button", { name: /^Yes, compare/ })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Undo" })).toHaveFocus();

    // A row decided by hand since then keeps its decision.
    openTab(/Price comparison/);
    fireEvent.click(screen.getByRole("button", { name: /^Change the product for Destined Rivals Booster Box damaged/ }));
    fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(tile("Compared")).toHaveTextContent("0");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    openTab(/Not compared/);
    expect(screen.getByText("X-1").closest("tr")).toHaveTextContent("You left this row out.");
    expect(screen.getByRole("button", { name: "Say yes to all 2 suggestions" })).toBeInTheDocument();
  });

  it("only takes the rows the search shows", async () => {
    await upload(DOUBTFUL);
    openTab(/Not compared/);
    search("dented");
    fireEvent.click(await screen.findByRole("button", { name: "Say yes to the 2 suggestions found" }));
    expect(tile("Compared")).toHaveTextContent("2");
    search("");
    expect(await screen.findByText("X-1")).toBeInTheDocument();
  });
});

describe("the keyboard focus", () => {
  it("goes to the tab that the link in the summary opens", async () => {
    await upload(CSV);
    const link = screen.getByRole("button", { name: "See the row that is not compared" });
    link.focus();
    fireEvent.click(link);
    expect(screen.getByRole("tab", { name: "Not compared (1)" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Not compared (1)" })).toHaveAttribute("aria-selected", "true");
  });

  it("goes to the next row when a decision takes a row out of the table", async () => {
    await upload([
      HEADER,
      "a,Paradox Rift ETB,X-1,60,30",
      "b,Destined Rivals Booster Box damaged,X-2,60,30",
      "c,Destined Rivals Booster Bundle dented,X-3,60,30",
    ].join("\n"));
    openTab(/Not compared/);
    fireEvent.click(screen.getByRole("columnheader", { name: "Row" }).querySelector("button")!);
    const press = (name: string | RegExp) => {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button);
    };
    press("Choose product for Paradox Rift ETB");
    press(/Iron Valiant/);
    expect(screen.getByRole("button", { name: /^Yes, compare it: Destined Rivals Booster Box damaged/ })).toHaveFocus();
    // The last row has none after it.
    press("Choose product for Destined Rivals Booster Bundle dented");
    press(/^Destined Rivals Booster Bundle/);
    expect(screen.getByRole("button", { name: /^Yes, compare it: Destined Rivals Booster Box damaged/ })).toHaveFocus();
    press(/^Yes, compare it: Destined Rivals Booster Box damaged/);
    expect(screen.getByRole("tabpanel")).toHaveFocus();
  });
});

describe("what a screen reader is told", () => {
  /** What was put into the quiet texts of the page, one after the other. */
  const listen = () => {
    const heard: string[] = [];
    for (const region of document.querySelectorAll('[aria-live="polite"]')) {
      new MutationObserver(() => {
        if (region.textContent) heard.push(region.textContent);
      }).observe(region, { childList: true, characterData: true, subtree: true });
    }
    return heard;
  };
  const threshold = (value: string) =>
    fireEvent.change(screen.getByLabelText("Threshold %"), { target: { value } });
  const wait = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("how many rows a search finds, once the typing stops, and never twice", async () => {
    await upload(CSV);
    const heard = listen();
    for (const text of ["a", "al", "alpha"]) {
      search(text);
      await wait(300);
    }
    expect(heard).toEqual([]);
    await wait(1000);
    expect(heard).toEqual(["1 row found"]);
    search("alpha box");
    await wait(1000);
    expect(heard).toHaveLength(1);
    search("zzzz");
    await wait(1000);
    search("");
    await wait(1000);
    expect(heard.slice(1)).toEqual(["No row fits your search.", "2 rows found"]);
  });

  it("nothing about rows that another tab or a new file brings", async () => {
    await upload(CSV);
    search("alpha");
    await wait(1000);
    const heard = listen();
    openTab(/Not compared/);
    await wait(1000);
    openTab(/Price comparison/);
    await choose(CSV);
    await wait(1000);
    expect(heard).toEqual([]);
    // The same words about the new file are news.
    search("alpha");
    await wait(1000);
    expect(heard).toEqual(["1 row found"]);
  });

  it("what another threshold does", async () => {
    await upload(CSV);
    const heard = listen();
    threshold("1");
    threshold("10");
    await wait(1000);
    expect(heard).toEqual(["1 below, 0 above and 1 within the threshold."]);
    threshold("5");
    await wait(1000);
    expect(heard.at(-1)).toBe("1 below, 1 above and 0 within the threshold.");
    expect(heard).toHaveLength(2);
  });

  it("nothing about a threshold while there is no rate to compare with", async () => {
    await upload(CSV, currencyWrapper("CAD", null));
    const heard = listen();
    threshold("10");
    await wait(1000);
    expect(heard).toEqual([]);
  });

  it("nothing about a threshold while there is no file", async () => {
    render(<Site />);
    const heard = listen();
    threshold("10");
    await wait(1000);
    expect(heard).toEqual([]);
  });
});

describe("the uploaded file", () => {
  const removeFile = () => fireEvent.click(screen.getByRole("button", { name: "Remove the file" }));
  const inQuestion = () => within(screen.getByRole("dialog", { name: "Remove the file?" }));

  it("is asked about before the page is left once there are choices to lose", async () => {
    const leave = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const view = await upload(CSV);
    expect(leave()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Change the product for Beta Bundle" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    expect(leave()).toBe(true);
    // The choices are kept while the seller looks at another page, so that one asks too.
    view.rerender(<Site page="home" />);
    expect(leave()).toBe(true);
    view.rerender(<Site />);
    expect(leave()).toBe(true);
    removeFile();
    fireEvent.click(inQuestion().getByRole("button", { name: "Remove the file" }));
    expect(leave()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText(/^Upload Shopify CSV/)).toHaveFocus();
  });

  it("is removed at once when there is no choice to lose", async () => {
    await upload(CSV);
    removeFile();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Choose products_export.csv")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Upload Shopify CSV/)).toHaveFocus();
  });

  it("takes the question along when a sign-out removes it, so that the next file does not bring it back", async () => {
    mockAuth = { user: { id: "seller" }, sessionStatus: "authenticated" };
    const view = await upload(CSV);
    const leaveOut = () => {
      fireEvent.click(screen.getByRole("button", { name: "Change the product for Beta Bundle" }));
      fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    };
    leaveOut();
    removeFile();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    mockAuth = { user: null, sessionStatus: "anonymous" };
    view.rerender(<Site />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await choose(CSV);
    leaveOut();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays with its choices when the seller thinks again", async () => {
    await upload(CSV);
    fireEvent.click(screen.getByRole("button", { name: "Change the product for Beta Bundle" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave this row out" }));
    removeFile();
    expect(
      inQuestion().getByText("You decided about 1 row. That choice goes with the file. To keep it, upload a corrected file without removing this one.")
    ).toBeInTheDocument();
    fireEvent.click(inQuestion().getByRole("button", { name: "Keep the file" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("products_export.csv")).toBeInTheDocument();
    openTab(/Not compared/);
    expect(screen.getByText(/You left this row out/)).toBeInTheDocument();
  });

  it("says what to do with a .zip file and with a workbook, and that the picker takes every CSV", async () => {
    await upload(CSV);
    await choose("PK\u0003\u0004products_export.csv", "shop.zip");
    expect(screen.getByRole("alert")).toHaveTextContent("This is a .zip file. Open it and upload the CSV file inside.");
    await choose("PK\u0003\u0004xl/workbook.xml", "shop.xlsx");
    expect(screen.getByRole("alert")).toHaveTextContent(/^This is an Excel workbook/);
    expect(screen.getByLabelText<HTMLInputElement>(/^Upload Shopify CSV/).accept).toContain("text/comma-separated-values");
  });

  it("is gone once the account that used it is signed out, or another one is signed in", async () => {
    for (const next of [null, { id: "someone-else" }]) {
      mockAuth = { user: { id: "seller" }, sessionStatus: "authenticated" };
      const view = await upload(CSV);
      expect(screen.getByText("SKU-A")).toBeInTheDocument();
      // A check that got no answer says nothing about the account.
      mockAuth = { user: null, sessionStatus: "unknown" };
      view.rerender(<Site />);
      expect(screen.getByText("SKU-A")).toBeInTheDocument();
      // Signed out on another page.
      view.rerender(<Site page="home" />);
      mockAuth = { user: next, sessionStatus: next ? "authenticated" : "anonymous" };
      view.rerender(<Site page="home" />);
      view.rerender(<Site />);
      expect(screen.queryByText("SKU-A")).toBeNull();
      expect(screen.queryByText("products_export.csv")).toBeNull();
      view.unmount();
    }
  });

  it("stays for a visitor without an account, also when they sign in", async () => {
    const view = await upload(CSV);
    mockAuth = { user: { id: "seller" }, sessionStatus: "authenticated" };
    view.rerender(<Site />);
    expect(screen.getByText("SKU-A")).toBeInTheDocument();
  });

  it("is still there after a look at another page, with the choices and settings", async () => {
    const { unmount } = await upload(CSV);
    openTab(/Shopify margin/);
    search("alpha");
    unmount();
    render(<CompareDashboard initialMarketProducts={MARKET} />, { wrapper: currencyWrapper("CAD", 1.5) });
    expect(screen.getByText("products_export.csv")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Shopify margin" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: /search/i })).toHaveValue("alpha");
    expect(screen.getByText("SKU-A")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove the file" }));
    expect(screen.queryByText("SKU-A")).toBeNull();
    expect(screen.getByText("Choose products_export.csv")).toBeInTheDocument();
  });

  it("stays when a second file cannot be used", async () => {
    await upload(CSV);
    await choose("Name\nnothing useful", "wrong.csv");
    expect(screen.getByRole("alert")).toHaveTextContent(/^Missing required columns/);
    expect(screen.getByText("Could not use wrong.csv")).toBeInTheDocument();
    expect(screen.getByText("SKU-A")).toBeInTheDocument();
    await choose(CSV);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not hide that market prices are missing, and is compared once they load", async () => {
    (fetchMarketProductsClient as jest.Mock).mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(
      CATALOGUE.map((p) => ({ ...p, url: "", last_updated: "" }))
    );
    render(<CompareDashboard />, { wrapper: currencyWrapper("CAD", 1.5) });
    await choose(`${HEADER}\na,Destined Rivals Booster Box,X,160,120`);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load current market prices.*Your file is kept/);
    expect(screen.queryByText(/^Upload a Shopify CSV to see/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/matched by title/)).toBeInTheDocument();
  });
});

describe("the threshold", () => {
  it("can be emptied and typed again, and never goes negative", async () => {
    await upload(CSV);
    const box = screen.getByLabelText("Threshold %");
    const type = (value: string) => fireEvent.change(box, { target: { value } });
    // SKU-A is 6.7% above the market.
    expect(tile("Above Threshold")).toHaveTextContent("1");
    type("");
    expect(box).toHaveValue("");
    expect(tile("Above Threshold")).toHaveTextContent("1");
    type("10");
    expect(box).toHaveValue("10");
    expect(tile("Above Threshold")).toHaveTextContent("0");
    type("-5");
    expect(box).toHaveValue("10");
    type("7,5");
    expect(box).toHaveValue("7.5");
    type("");
    fireEvent.blur(box);
    expect(box).toHaveValue("7.5");
  });
});
