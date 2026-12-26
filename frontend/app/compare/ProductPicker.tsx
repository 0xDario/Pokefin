"use client";

import { useId, useRef, useState } from "react";
import Dialog from "../components/ui/Dialog";
import { useCurrency } from "../context/CurrencyContext";
import { rankBySearch } from "../lib/productSearch";
import type { ComparisonRow } from "./compareMath";
import { marketProductName, type MarketProduct } from "./marketProducts";

const MAX_RESULTS = 20;
const FOOTER_BUTTON =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeblue)]";

/** Lets the seller say which product an uploaded row is. */
export default function ProductPicker({
  row,
  products,
  picked,
  onPick,
  onClose,
}: {
  row: ComparisonRow;
  products: MarketProduct[];
  /** The seller already decided about this row, so there is something to undo. */
  picked: boolean;
  /** A product id, null to leave the row out, undefined to match automatically again. */
  onPick: (choice: number | null | undefined) => void;
  onClose: () => void;
}) {
  const { formatPrice } = useCurrency();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const matches = searching ? rankBySearch(products, query) : row.candidates;
  const results = matches.slice(0, MAX_RESULTS);
  const heading = !searching
    ? results.length > 0
      ? "Our best guesses"
      : "Search for the product above."
    : results.length === 0
      ? "No product found. Try the set name, its code or the product type."
      : matches.length > MAX_RESULTS
        ? `The first ${MAX_RESULTS} of ${matches.length} products`
        : `${matches.length} ${matches.length === 1 ? "product" : "products"} found`;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Choose the product"
      initialFocusRef={inputRef}
      footer={
        <>
          {picked && (
            <button type="button" onClick={() => onPick(undefined)} className={FOOTER_BUTTON}>
              Undo my choice
            </button>
          )}
          <button type="button" onClick={() => onPick(null)} className={FOOTER_BUTTON}>
            Leave this row out
          </button>
        </>
      }
    >
      <div className="space-y-4 p-4">
        <p className="text-sm text-slate-600">
          Row {row.line} of your file: <span className="font-semibold text-slate-900">{row.title}</span>
          {row.sku && row.sku !== row.title && <> (SKU {row.sku})</>}
        </p>
        <div>
          <label htmlFor={inputId} className="block text-sm font-semibold text-slate-700">
            Search our catalogue
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="destined rivals etb"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)]"
          />
        </div>
        <div>
          <p role="status" className="text-xs font-medium text-slate-600">
            {heading}
          </p>
          <ul className="mt-2 divide-y divide-slate-200">
            {results.map((product) => (
              <li key={product.id}>
                <button
                  type="button"
                  onClick={() => onPick(product.id)}
                  className="flex w-full items-baseline justify-between gap-4 px-2 py-2.5 text-left text-sm hover:bg-slate-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pf-pokeblue)]"
                >
                  <span className="font-medium text-slate-900">
                    {marketProductName(product)}
                    {product.id === row.product?.id && row.status !== "check" && (
                      <span className="font-normal text-slate-600"> (current match)</span>
                    )}
                  </span>
                  <span className="shrink-0 text-slate-600">
                    {formatPrice(product.usd_price, { missing: "No current price" })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Dialog>
  );
}
