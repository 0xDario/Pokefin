import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CompareDashboard from "../CompareDashboard";
import type { MarketProduct } from "../marketProducts";

// The server supplies both, so the browser fetchers must not run. Mocked so
// the Supabase client is never constructed under jsdom.
jest.mock("../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn(),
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

async function upload(csv: string) {
  const { container } = render(
    <CompareDashboard
      initialMarketProducts={MARKET}
      initialExchangeRate={{ rate: 1.5, date: "2026-09-25T00:00:00" }}
    />
  );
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
    render(
      <CompareDashboard
        initialMarketProducts={MARKET}
        initialExchangeRate={{ rate: 1.5, date: "2026-09-25T00:00:00" }}
      />
    );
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
