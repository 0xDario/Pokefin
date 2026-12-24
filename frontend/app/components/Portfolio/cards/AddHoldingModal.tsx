"use client";

import { useEffect, useId, useRef, useState } from "react";
import ProductSearchSelect from "../shared/ProductSearchSelect";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import { addHolding } from "../../../lib/portfolioApi";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import { formatInteger } from "../../../lib/format";
import type { HoldingWithProduct, ProductSearchResult } from "../types";
import {
  QUANTITY_MAX,
  QUANTITY_MIN,
  PRICE_MAX,
  PRICE_MIN,
  clampNotes,
  isValidPastDate,
  isValidPrice,
  isValidQuantity,
  maxPurchaseDateKey,
} from "../../../lib/validation";

interface AddHoldingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (holding: HoldingWithProduct) => void;
}

export default function AddHoldingModal({
  isOpen,
  onClose,
  onSuccess,
}: AddHoldingModalProps) {
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(() => maxPurchaseDateKey());
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  useFocusAfterBusy(loading);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key per distinct submission (F033). A retry with the same
  // values reuses it, so a request that reached the database before its
  // response was lost dedupes on portfolio_holdings_idem_uidx instead of
  // inserting a second row. Changing any field mints a new key, so edited
  // values are never swallowed as a "duplicate" of an earlier attempt. The
  // modal unmounts on close, so the next holding never inherits this key.
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);
  const fieldId = useId();
  const productInputId = `${fieldId}-product`;
  const productLabelId = `${fieldId}-product-label`;
  const quantityId = `${fieldId}-quantity`;
  const priceId = `${fieldId}-price`;
  const dateId = `${fieldId}-date`;
  const notesId = `${fieldId}-notes`;
  const productInputRef = useRef<HTMLInputElement>(null);

  // Pre-fill purchase price when a product is selected.
  //
  // The else branch matters: the freshness guard nulls the price of a product
  // it cannot value, and without clearing, switching from a priced product to
  // an unpriced one leaves the FIRST product's price in the field, which then
  // saves as the new holding's cost basis. A wrong number written to the
  // portfolio is worse than an empty field the user has to fill in.
  // Done in the selection handler rather than an effect, so no state is set
  // during an effect (react-hooks/set-state-in-effect).
  const handleProductSelect = (product: ProductSearchResult | null) => {
    setSelectedProduct(product);
    if (!product) return; // clearing the product keeps the typed price, as before
    setPurchasePrice(hasCurrentPrice(product) ? (product.usd_price as number).toFixed(2) : "");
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
      setError("Please select a product");
      return;
    }

    const qty = parseInt(quantity, 10);
    if (!isValidQuantity(qty)) {
      setError(`Quantity must be a whole number between ${QUANTITY_MIN} and ${QUANTITY_MAX}`);
      return;
    }

    const price = parseFloat(purchasePrice);
    if (!isValidPrice(price)) {
      setError(`Purchase price must be between ${PRICE_MIN} and ${formatInteger(PRICE_MAX)}`);
      return;
    }

    if (!isValidPastDate(purchaseDate, maxPurchaseDateKey())) {
      setError("Please select a valid date that is not in the future");
      return;
    }

    const cleanNotes = clampNotes(notes);
    const signature = JSON.stringify([selectedProduct.id, qty, price, purchaseDate, cleanNotes]);
    let attempt = attemptRef.current;
    if (attempt === null || attempt.signature !== signature) {
      attempt = { signature, key: crypto.randomUUID() };
      attemptRef.current = attempt;
    }

    setLoading(true);
    const result = await addHolding({
      product_id: selectedProduct.id,
      quantity: qty,
      purchase_price_usd: price,
      purchase_date: purchaseDate,
      notes: cleanNotes,
      client_idempotency_key: attempt.key,
    });
    setLoading(false);

    if (result.status === "error") {
      setError(result.message);
      return;
    }
    // "inserted" and "duplicate" are both success: the holding is saved.
    onSuccess(result.holding);
    if (mountedRef.current) onClose();
  };

  if (!isOpen) return null;

  return (
    <Dialog open={isOpen} onClose={onClose} title="Add Holding" initialFocusRef={productInputRef}>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {/* Product Selection */}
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
          />
        </div>

        {/* Quantity and Price Row. On a phone the price gets the wider part, and
            on the narrowest ones its own line, so that "US$ 12500.50" fits. */}
        <div className="grid gap-4 min-[360px]:grid-cols-[2fr_3fr] sm:grid-cols-2">
          <div>
            <label htmlFor={quantityId} className="block text-sm font-medium text-slate-700 mb-1">
              Quantity
            </label>
            <input
              id={quantityId}
              type="number"
              min="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900"
            />
          </div>
          <div>
            <label htmlFor={priceId} className="block text-sm font-medium text-slate-700 mb-1">
              Purchase Price (USD)
            </label>
            <div className="relative">
              <span aria-hidden="true" className="absolute left-3 top-2.5 text-slate-500">US$</span>
              <input
                id={priceId}
                type="number"
                step="0.01"
                min="0"
                value={purchasePrice}
                onChange={(e) => setPurchasePrice(e.target.value)}
                className="w-full pl-12 pr-2 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Purchase Date */}
        <div>
          <label htmlFor={dateId} className="block text-sm font-medium text-slate-700 mb-1">
            Purchase Date
          </label>
          <input
            id={dateId}
            type="date"
            value={purchaseDate}
            max={maxPurchaseDateKey()}
            onChange={(e) => setPurchaseDate(e.target.value)}
            className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900"
          />
        </div>

        {/* Notes */}
        <div>
          <label htmlFor={notesId} className="block text-sm font-medium text-slate-700 mb-1">
            Notes (optional)
          </label>
          <textarea
            id={notesId}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white text-slate-900 resize-none placeholder:text-slate-500"
            placeholder="e.g., Purchased from local game store"
          ></textarea>
        </div>

        {/* Error */}
        {error && <FormAlert message={error} className="text-rose-600 text-sm" />}

        {/* Footer */}
        <div className="flex justify-end gap-3 pt-4 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
          >
            Cancel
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
