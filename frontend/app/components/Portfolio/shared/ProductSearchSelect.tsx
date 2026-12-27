"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useProductSearch } from "../hooks";
import { useLatePrices } from "../hooks/useLatePrices";
import { useCurrency } from "../../../context/CurrencyContext";
import Price from "../../Price";
import type { ProductSearchResult } from "../types";
import ProductThumb from "./ProductThumb";

interface ProductSearchSelectProps {
  /** Called again with the chosen product when its price arrives late. */
  onSelect: (product: ProductSearchResult | null) => void;
  selectedProduct: ProductSearchResult | null;
  placeholder?: string;
  /** id for the text input, so the parent's <label htmlFor> names it. */
  inputId?: string;
  /** id of the parent's visible label; names the selected-product group. */
  labelId?: string;
  /** Lets the parent dialog put initial focus on the input. */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** id of the error about this field, when there is one. */
  errorId?: string;
}

const NONE: ProductSearchResult[] = [];
const missingPrice = ({ price_unavailable }: ProductSearchResult) =>
  price_unavailable ? "Price not loaded" : "No price available";

type PendingFocus = "input" | "clear" | null;

function getProductDisplayName(product: ProductSearchResult) {
  const setName = product.sets?.name || "Unknown Set";
  const productType = product.product_types?.label || product.product_types?.name || "";
  const variant = product.variant ? ` (${product.variant})` : "";
  return `${setName} - ${productType}${variant}`;
}

/**
 * Editable combobox with a listbox popup (WAI-ARIA APG "combobox with list
 * autocomplete"). DOM focus stays on the input; the highlighted option is
 * exposed with aria-activedescendant. ArrowDown/ArrowUp move (wrapping),
 * Enter picks (or presses the button of a failed search), Escape closes the popup first, then clears the text, and only
 * then lets the dialog close.
 */
export default function ProductSearchSelect({
  onSelect,
  selectedProduct,
  placeholder = "Search for a product…",
  inputId,
  labelId,
  inputRef,
  errorId,
}: ProductSearchSelectProps) {
  const { formatPrice } = useCurrency();
  const { searchQuery, setSearchQuery, results, total, loading, error, reloadNeeded, retry } = useProductSearch();
  const recover = () => (reloadNeeded ? window.location.reload() : retry());
  const selected = useMemo(() => (selectedProduct ? [selectedProduct] : NONE), [selectedProduct]);
  useLatePrices(selected, ([priced]) => onSelect(priced));
  const [isOpen, setIsOpen] = useState(false);
  // The highlight remembers which query it belongs to, so new results for a
  // new query start unhighlighted without a setState-in-effect reset.
  const [active, setActive] = useState<{ query: string; index: number }>({ query: "", index: -1 });
  const containerRef = useRef<HTMLDivElement>(null);
  const ownInputRef = useRef<HTMLInputElement>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<PendingFocus>(null);
  const textInputRef = inputRef ?? ownInputRef;
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (productId: number) => `${baseId}-option-${productId}`;

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const displayProducts = results;
  const listboxOpen = isOpen && !loading && displayProducts.length > 0;
  const activeIndex =
    listboxOpen && active.query === searchQuery && active.index < displayProducts.length
      ? active.index
      : -1;
  const activeProduct = activeIndex >= 0 ? displayProducts[activeIndex] : null;
  const activeOptionId = activeProduct ? optionId(activeProduct.id) : undefined;

  // Selecting swaps the input for the selected-product card and clearing
  // swaps it back; either way the focused element unmounts. Put focus on the
  // control that replaced it instead of letting it fall to <body>.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (target === null) return;
    pendingFocusRef.current = null;
    if (target === "clear") clearButtonRef.current?.focus();
    else textInputRef.current?.focus();
  }, [selectedProduct, textInputRef]);

  // Keep the highlighted option visible in the scrolling popup.
  useEffect(() => {
    if (!activeOptionId) return;
    // scrollIntoView is missing in jsdom, hence the optional call.
    document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOptionId]);

  const handleSelect = (product: ProductSearchResult) => {
    pendingFocusRef.current = "clear";
    onSelect(product);
    setSearchQuery("");
    setIsOpen(false);
    setActive({ query: "", index: -1 });
  };

  const handleClear = () => {
    pendingFocusRef.current = "input";
    onSelect(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        setIsOpen(true);
        const count = displayProducts.length;
        if (loading || count === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        const from = activeIndex === -1 ? (step === 1 ? -1 : count) : activeIndex;
        setActive({ query: searchQuery, index: (from + step + count) % count });
        return;
      }
      case "Enter":
        if (isOpen && error) {
          event.preventDefault();
          recover();
          return;
        }
        // With the popup closed, Enter keeps its normal meaning (submit).
        if (!listboxOpen) return;
        event.preventDefault();
        if (activeProduct) handleSelect(activeProduct);
        return;
      case "Escape":
        if (isOpen) {
          event.preventDefault(); // the Dialog sees this and stays open
          setIsOpen(false);
        } else if (searchQuery) {
          event.preventDefault();
          setSearchQuery("");
        }
        return;
      case "Tab":
        setIsOpen(false);
        return;
    }
  };

  const cutNotice =
    total > displayProducts.length
      ? `These are the best ${displayProducts.length} of ${total} matches. Add a word to narrow them down.`
      : null;

  const statusMessage =
    !isOpen || searchQuery.trim().length < 2
      ? ""
      : loading
        ? "Searching…"
        : error
          ? `${error} Press Enter to ${reloadNeeded ? "reload the page" : "search again"}.`
          : displayProducts.length === 0
            ? "No products found"
            : `${displayProducts.length} product${displayProducts.length === 1 ? "" : "s"} found. ${cutNotice ? `${cutNotice} ` : ""}Use the up and down arrow keys to choose one.`;

  return (
    <div className="relative" ref={containerRef}>
      {selectedProduct ? (
        <div
          role="group"
          aria-labelledby={labelId}
          className="flex items-center gap-3 p-3 border border-slate-300 rounded-lg bg-slate-50"
        >
          {selectedProduct.image_url && (
            <ProductThumb imageUrl={selectedProduct.image_url} className="h-12 w-12" />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-medium text-slate-900">
              {getProductDisplayName(selectedProduct)}
            </p>
            <p className="text-sm text-slate-600">
              {selectedProduct.usd_price === null ? (
                missingPrice(selectedProduct)
              ) : (
                <>
                  Current: <Price usd={selectedProduct.usd_price} showUsd />
                </>
              )}
            </p>
          </div>
          <button
            ref={clearButtonRef}
            type="button"
            onClick={handleClear}
            aria-label={`Clear selected product: ${getProductDisplayName(selectedProduct)}`}
            className="-m-1.5 rounded-md p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeblue)]"
          >
            <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      ) : (
        <>
          <input
            ref={textInputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={listboxOpen}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-invalid={errorId ? true : undefined}
            aria-describedby={errorId}
            autoComplete="off"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setIsOpen(true);
            }}
            onClick={() => setIsOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="w-full px-4 py-2 border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900 placeholder:text-slate-500"
          />

          {isOpen && (
            <div className="absolute z-50 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-72 overflow-y-auto">
              {loading ? (
                <div className="p-4 text-center text-slate-500">
                  <div aria-hidden="true" className="animate-spin h-5 w-5 border-2 border-[var(--pf-pokeball)] border-t-transparent rounded-full mx-auto"></div>
                </div>
              ) : error ? (
                <div className="p-4 text-center text-sm text-rose-700">
                  <p>{error}</p>
                  {/* Tab closes the popup; from the keyboard, Enter in the field does this. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={recover}
                    className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50"
                  >
                    {reloadNeeded ? "Reload the page" : "Try again"}
                  </button>
                </div>
              ) : displayProducts.length === 0 ? (
                <div className="p-4 text-center text-slate-500">
                  {searchQuery.trim().length >= 2
                    ? "No products found. Try the set name, its code or the product type."
                    : "Type at least 2 characters to search."}
                </div>
              ) : (
                <>
                  <ul id={listboxId} role="listbox" aria-label="Matching products">
                    {displayProducts.map((product, index) => {
                      const highlighted = index === activeIndex;
                      return (
                        <li
                          key={product.id}
                          id={optionId(product.id)}
                          role="option"
                          aria-selected={highlighted}
                          // Keep DOM focus on the input while clicking an option.
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => handleSelect(product)}
                          className={`flex w-full cursor-pointer items-center gap-3 p-3 text-left ${
                            highlighted ? "bg-slate-100" : "hover:bg-slate-100"
                          }`}
                        >
                          <ProductThumb imageUrl={product.image_url} className="h-10 w-10" />
                          <div className="flex-1 min-w-0">
                            {/* Never cut off: the variant, at the end, is what tells two products apart. */}
                            <p className="font-medium text-slate-900">{getProductDisplayName(product)}</p>
                            <p className="text-sm text-slate-600">
                              {formatPrice(product.usd_price, { missing: missingPrice(product) })}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {cutNotice && (
                    <p className="border-t border-slate-200 p-3 text-sm text-slate-600">{cutNotice}</p>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>
    </div>
  );
}
