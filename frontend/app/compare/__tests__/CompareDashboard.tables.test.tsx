import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import type { MarketProduct } from "../marketProducts";
import { currencyWrapper } from "../../lib/testing/currency";

// The server supplies the catalog, so the browser must not fetch it. Mocked so
// the Supabase client is never constructed under jsdom.
jest.mock("../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn().mockResolvedValue(null),
}));
jest.mock("../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
}));

const MARKET: Record<string, MarketProduct> = {
  "SKU-A": { sku: "SKU-A", marketPriceUsd: 100, releaseDate: "2026-01-01" },
  "SKU-B": { sku: "SKU-B", marketPriceUsd: 50, releaseDate: "2026-02-01" },
};

const CSV = [
  "Handle,Title,Variant SKU,Variant Price,Cost per item",
  'a,"Alpha Box, sealed",SKU-A,160,120',
  "b,Beta Bundle,SKU-B,60,",
  "c,Not in catalog,SKU-Z,10,5",
].join("\n");

async function upload(csv: string, wrapper = currencyWrapper("CAD", 1.5)) {
  const { container } = render(<CompareDashboard initialMarketProducts={MARKET} />, { wrapper });
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([csv], "products_export.csv", { type: "text/csv" });
  // jsdom's File may lack text(); the component awaits it.
  Object.defineProperty(file, "text", { value: () => Promise.resolve(csv) });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}

async function renderWithUpload() {
  await upload(CSV);
  await screen.findByText("SKU-A");
}

describe("CompareDashboard tables", () => {
  it("renders exactly one table, the price comparison, after an upload", async () => {
    await renderWithUpload();
    expect(screen.getAllByRole("table")).toHaveLength(1);
    const table = screen.getByRole("table", { name: /compared with market prices/i });
    // SKU-Z is not in the market catalog.
    expect(within(table).queryByText("SKU-Z")).toBeNull();
    // Market CAD = 100 * 1.5.
    expect(within(table).getByText("C$150.00")).toBeInTheDocument();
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

  it("compares nothing without an exchange rate, and says so", async () => {
    await upload(CSV, currencyWrapper("CAD", null));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("C$160.00")).toBeInTheDocument();
    expect(within(table).getByText("US$100.00")).toBeInTheDocument();
    expect(within(table).getAllByText("N/A")).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent(/could not get the exchange rate/);
  });

  it("switches tables with the tabs and the arrow keys", async () => {
    await renderWithUpload();
    fireEvent.click(screen.getByRole("tab", { name: "Shopify margin" }));
    expect(screen.getByRole("table", { name: /Shopify margin/i })).toBeInTheDocument();
    expect(screen.getAllByRole("table")).toHaveLength(1);

    const selected = screen.getByRole("tab", { name: "Shopify margin" });
    expect(selected).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Market margin" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("table", { name: /Market margin/i })).toBeInTheDocument();
  });

  it("keeps each table's sort when switching tabs", async () => {
    await renderWithUpload();
    fireEvent.click(screen.getByRole("button", { name: "SKU" }));
    fireEvent.click(screen.getByRole("tab", { name: "Market margin" }));
    fireEvent.click(screen.getByRole("tab", { name: "Price comparison" }));
    const header = screen.getAllByRole("columnheader")[0];
    expect(header).toHaveAttribute("aria-sort", "ascending");
  });

  it("filters rows from the search box", async () => {
    await renderWithUpload();
    fireEvent.change(screen.getByRole("textbox", { name: /search/i }), {
      target: { value: "beta" },
    });
    await waitFor(() => expect(screen.queryByText("SKU-A")).toBeNull());
    expect(screen.getByText("SKU-B")).toBeInTheDocument();
  });

  it("counts every matched row in the summary tiles, not only the filtered ones", async () => {
    await renderWithUpload();
    const matched = screen.getByText("Matched").parentElement as HTMLElement;
    expect(within(matched).getByText("2")).toBeInTheDocument();
  });

  it("says why the table is empty", async () => {
    render(<CompareDashboard initialMarketProducts={MARKET} />);
    expect(screen.getByText("Upload a Shopify CSV to see matched products.")).toBeInTheDocument();
    cleanup();

    await renderWithUpload();
    fireEvent.change(screen.getByRole("textbox", { name: /search/i }), {
      target: { value: "no such product" },
    });
    expect(await screen.findByText("No matched product fits your search.")).toBeInTheDocument();
  });

  it("says so when no sku in the file is in the catalog", async () => {
    await upload("Handle,Title,Variant SKU,Variant Price\nc,Not in catalog,SKU-Z,10");
    expect(await screen.findByText(/^None of the SKUs in this file match/)).toBeInTheDocument();
  });
});
