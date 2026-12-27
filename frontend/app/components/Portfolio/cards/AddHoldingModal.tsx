"use client";

import { useEffect, useId, useRef, useState } from "react";
import ProductSearchSelect from "../shared/ProductSearchSelect";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import { maxPurchaseDateKey } from "../../../lib/validation";
import type { Currency } from "../../../lib/currency";
import type { LeftChange } from "../../../lib/portfolioMemory";
import { currentPriceIn, toPurchasePriceInput, type MoneyView } from "../../../lib/purchaseCurrency";
import HoldingFields from "./HoldingFields";
import {
  addSignature,
  parseHoldingForm,
  withoutCorrected,
  type AddDraft,
  type HoldingFormError,
  type HoldingFormValues,
} from "./holdingForm";
import type { WriteResult } from "../hooks/usePortfolioData";
import type { NewHoldingInput, ProductSearchResult } from "../types";

interface AddHoldingModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** `left` gives what to keep for the visitor when this dialog is gone, and null while it can show a failure itself. */
  onAdd: (holding: NewHoldingInput, left: () => LeftChange | null) => WriteResult;
  view: MoneyView;
  /** An earlier attempt that failed after its dialog was closed. */
  unsaved?: AddDraft & { message: string };
}

export default function AddHoldingModal({ isOpen, onClose, onAdd, view, unsaved }: AddHoldingModalProps) {
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(unsaved?.product ?? null);
  const [values, setValues] = useState<HoldingFormValues>(
    () =>
      unsaved?.values ?? {
        quantity: "1",
        price: "",
        currency: view.currency,
        date: maxPurchaseDateKey(),
        notes: "",
      }
  );
  // A price somebody typed is what they paid, and stays. Until then the form suggests the market price.
  const [isPriceTyped, setIsPriceTyped] = useState(unsaved?.isPriceTyped ?? false);
  const [loading, setLoading] = useState(false);
  useFocusAfterBusy(loading);
  const [error, setError] = useState<HoldingFormError | null>(unsaved ? { field: null, message: unsaved.message } : null);
  const errorId = useId();
  // One idempotency key per distinct submission (F033). A retry with the same
  // values reuses it, so a request that reached the database before its
  // response was lost dedupes on portfolio_holdings_idem_uidx instead of
  // inserting a second row. Changing any field mints a new key, so edited
  // values are never swallowed as a "duplicate" of an earlier attempt. The
  // modal unmounts on close, so the next holding never inherits this key. Only
  // the same attempt, opened again after it failed, does.
  const attemptRef = useRef<AddDraft["attempt"] | null>(unsaved?.attempt ?? null);
  const productInputId = useId();
  const productLabelId = useId();
  const productInputRef = useRef<HTMLInputElement>(null);

  /** The product's market price today, in the currency it is paid in. */
  const marketPrice = (product: ProductSearchResult, currency: Currency): string => {
    if (!hasCurrentPrice(product)) return "";
    const { latestRate, dailyRates } = view;
    if (currency === "USD") return currentPriceIn(product.usd_price, { ...view, currency })!.toFixed(2);
    return latestRate ? currentPriceIn(product.usd_price, { currency, latestRate, dailyRates })!.toFixed(2) : "";
  };

  const suggest = (price: string) => {
    setValues((current) => ({ ...current, price }));
    if (price) setError((current) => withoutCorrected(current, { price }));
  };

  // A product without a current price empties the suggestion: the price of the
  // product chosen before would be saved as what this one cost.
  const handleProductSelect = (product: ProductSearchResult | null) => {
    setSelectedProduct(product);
    if (product) setError((current) => (current?.field === "product" ? null : current));
    if (!product || (isPriceTyped && values.price !== "")) return;
    setIsPriceTyped(false);
    suggest(marketPrice(product, values.currency));
  };

  const handleChange = (change: Partial<HoldingFormValues>) => {
    setValues((current) => ({ ...current, ...change }));
    setError((current) => withoutCorrected(current, change));
    if (change.price !== undefined) setIsPriceTyped(true);
    if (change.currency && selectedProduct && !isPriceTyped) {
      suggest(marketPrice(selectedProduct, change.currency));
    }
  };

  // Closing the dialog unmounts it, also while a save is still running. The
  // answer to that save must not close a dialog opened in the meantime.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!selectedProduct) {
      setError({ field: "product", message: "Please select a product" });
      return;
    }
    const parsed = parseHoldingForm(values);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }

    const { quantity, price, date, notes } = parsed.value;
    const holding = {
      product_id: selectedProduct.id,
      quantity,
      ...toPurchasePriceInput(price, values.currency),
      purchase_date: date,
      notes,
    };
    const signature = addSignature(holding);
    if (attemptRef.current?.signature !== signature) {
      attemptRef.current = { signature, key: crypto.randomUUID() };
    }

    setLoading(true);
    const attempt = attemptRef.current;
    const problem = await onAdd({ ...holding, client_idempotency_key: attempt.key }, () =>
      mountedRef.current ? null : { kind: "add", product: selectedProduct, values, isPriceTyped, attempt }
    );
    setLoading(false);
    if (problem) setError({ field: null, message: problem });
    else if (mountedRef.current) onClose();
  };

  if (!isOpen) return null;

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      title="Add Holding"
      initialFocusRef={productInputRef}
      // Then it was opened from a notice, maybe far below the Add Holding button that gets the focus.
      keepScroll={unsaved !== undefined}
    >
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        <div>
          <label id={productLabelId} htmlFor={productInputId} className="block text-sm font-medium text-slate-700 mb-1">
            Product
          </label>
          <ProductSearchSelect
            onSelect={handleProductSelect}
            selectedProduct={selectedProduct}
            inputId={productInputId}
            labelId={productLabelId}
            inputRef={productInputRef}
            errorId={error?.field === "product" ? errorId : undefined}
          />
        </div>

        <HoldingFields values={values} onChange={handleChange} view={view} error={error} errorId={errorId} />

        {error && (
          <div id={errorId}>
            <FormAlert message={error.message} className="text-rose-600 text-sm" />
          </div>
        )}

        <div className="flex justify-end gap-3 pt-4 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
          >
            {/* Closing does not stop a save that is on its way. */}
            {loading ? "Close" : "Cancel"}
          </button>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium rounded-lg transition-colors disabled:opacity-50"
          >
            {loading ? "Adding…" : "Add Holding"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
