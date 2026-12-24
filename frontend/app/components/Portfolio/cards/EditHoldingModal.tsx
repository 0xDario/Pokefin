"use client";

import { useEffect, useId, useRef, useState } from "react";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import { updateHolding } from "../../../lib/portfolioApi";
import { formatInteger } from "../../../lib/format";
import type { HoldingWithProduct, UpdateHolding } from "../types";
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

interface EditHoldingModalProps {
  holding: HoldingWithProduct;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (holding: HoldingWithProduct) => void;
}

/**
 * Latest date the edit form accepts: today by the viewer's and the DB's
 * calendars (F060), or the holding's own stored date if that is later. A
 * holding saved in the evening before this fix can carry the UTC "tomorrow";
 * the DB accepted it, so re-saving it unchanged must not be blocked.
 */
function editMaxDate(storedDate: string): string {
  const max = maxPurchaseDateKey();
  return storedDate > max ? storedDate : max;
}

export default function EditHoldingModal({
  holding,
  isOpen,
  onClose,
  onSuccess,
}: EditHoldingModalProps) {
  // Mounted fresh (keyed by holding id) for every edit, so state is seeded
  // once from the holding instead of copied in by an effect.
  const [quantity, setQuantity] = useState(() => holding.quantity.toString());
  const [purchasePrice, setPurchasePrice] = useState(() => holding.purchase_price_usd.toFixed(2));
  const [purchaseDate, setPurchaseDate] = useState(() => holding.purchase_date);
  const [notes, setNotes] = useState(() => holding.notes || "");
  const [loading, setLoading] = useState(false);
  useFocusAfterBusy(loading);
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  const quantityId = `${fieldId}-quantity`;
  const priceId = `${fieldId}-price`;
  const dateId = `${fieldId}-date`;
  const notesId = `${fieldId}-notes`;
  const quantityRef = useRef<HTMLInputElement>(null);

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

    if (!isValidPastDate(purchaseDate, editMaxDate(holding.purchase_date))) {
      setError("Please select a valid date that is not in the future");
      return;
    }

    setLoading(true);

    const updates: UpdateHolding = {
      quantity: qty,
      purchase_price_usd: price,
      purchase_date: purchaseDate,
      notes: clampNotes(notes),
    };

    const result = await updateHolding(holding.id, updates);
    setLoading(false);

    if (result.ok) {
      onSuccess(result.holding);
      if (mountedRef.current) onClose();
    } else {
      setError(result.message);
    }
  };

  if (!isOpen) return null;

  const product = holding.products;
  const setName = product?.sets?.name || "Unknown Set";
  const productType = product?.product_types?.label || product?.product_types?.name || "";
  const variant = product?.variant ? ` (${product.variant})` : "";

  return (
    <Dialog open={isOpen} onClose={onClose} title="Edit Holding" initialFocusRef={quantityRef}>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {/* Product Display (read-only) */}
        <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
          {product?.image_url ? (
            <img
              src={product.image_url}
              alt=""
              className="w-12 h-12 object-cover rounded"
            />
          ) : (
            <div className="w-12 h-12 bg-slate-200 rounded"></div>
          )}
          <div>
            <p className="font-medium text-slate-900">
              {setName}
            </p>
            <p className="text-sm text-slate-500">
              {productType}{variant}
            </p>
          </div>
        </div>

        {/* Quantity and Price Row. On a phone the price gets the wider part, and
            on the narrowest ones its own line, so that "US$ 12500.50" fits. */}
        <div className="grid gap-4 min-[360px]:grid-cols-[2fr_3fr] sm:grid-cols-2">
          <div>
            <label htmlFor={quantityId} className="block text-sm font-medium text-slate-700 mb-1">
              Quantity
            </label>
            <input
              ref={quantityRef}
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
            max={editMaxDate(holding.purchase_date)}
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
            {loading ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
