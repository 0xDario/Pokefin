"use client";

import { useEffect, useRef, useState } from "react";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import { holdingNameParts } from "../../../lib/portfolio";
import type { MoneyView } from "../../../lib/purchaseCurrency";
import HoldingFields from "./HoldingFields";
import { changedFields, formValuesOf, parseHoldingForm, type HoldingFormValues } from "./holdingForm";
import type { WriteResult } from "../hooks/usePortfolioData";
import type { HoldingWithProduct, UpdateHolding } from "../types";

interface EditHoldingModalProps {
  holding: HoldingWithProduct;
  isOpen: boolean;
  onClose: () => void;
  onSave: (holdingId: number, updates: UpdateHolding) => WriteResult;
  view: MoneyView;
}

export default function EditHoldingModal({ holding, isOpen, onClose, onSave, view }: EditHoldingModalProps) {
  // Mounted fresh (keyed by holding id) for every edit, so state is seeded
  // once from the holding instead of copied in by an effect.
  const [before] = useState(() => formValuesOf(holding));
  const [values, setValues] = useState(before);
  const [loading, setLoading] = useState(false);
  useFocusAfterBusy(loading);
  const [error, setError] = useState<string | null>(null);
  const failedAttemptsRef = useRef<HoldingFormValues[]>([]);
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

    const parsed = parseHoldingForm(values, before);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const updates = changedFields(values, before, parsed.value, holding, failedAttemptsRef.current);
    if (!updates) {
      onClose();
      return;
    }

    setLoading(true);
    const problem = await onSave(holding.id, updates);
    setLoading(false);
    if (problem) {
      failedAttemptsRef.current.push(values);
      setError(problem);
    } else if (mountedRef.current) onClose();
  };

  if (!isOpen) return null;

  const { title, detail } = holdingNameParts(holding);

  return (
    <Dialog open={isOpen} onClose={onClose} title="Edit Holding" initialFocusRef={quantityRef}>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {/* Product Display (read-only) */}
        <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
          {holding.products?.image_url ? (
            <img src={holding.products.image_url} alt="" className="w-12 h-12 object-cover rounded" />
          ) : (
            <div className="w-12 h-12 bg-slate-200 rounded"></div>
          )}
          <div className="min-w-0">
            <p className="font-medium text-slate-900">{title}</p>
            <p className="text-sm text-slate-500">{detail}</p>
          </div>
        </div>

        <HoldingFields
          values={values}
          onChange={(change) => setValues((current) => ({ ...current, ...change }))}
          view={view}
          storedDate={before.date}
          quantityRef={quantityRef}
        />

        {error && <FormAlert message={error} className="text-rose-600 text-sm" />}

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
