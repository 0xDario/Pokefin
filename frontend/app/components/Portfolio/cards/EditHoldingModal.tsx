"use client";

import { useEffect, useId, useRef, useState } from "react";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import { holdingNameParts } from "../../../lib/portfolio";
import type { LeftChange } from "../../../lib/portfolioMemory";
import type { MoneyView } from "../../../lib/purchaseCurrency";
import ProductThumb from "../shared/ProductThumb";
import HoldingFields from "./HoldingFields";
import {
  changedFields,
  formValuesOf,
  parseHoldingForm,
  withoutCorrected,
  type EditDraft,
  type HoldingFormError,
  type HoldingFormValues,
} from "./holdingForm";
import type { WriteResult } from "../hooks/usePortfolioData";
import type { HoldingWithProduct, UpdateHolding } from "../types";

interface EditHoldingModalProps {
  holding: HoldingWithProduct;
  isOpen: boolean;
  onClose: () => void;
  /** `left` gives what to keep for the visitor when this dialog is gone, and null while it can show a failure itself. */
  onSave: (holdingId: number, updates: UpdateHolding, left: () => LeftChange | null) => WriteResult;
  view: MoneyView;
  /** An earlier attempt that failed after its dialog was closed. */
  unsaved?: EditDraft & { message: string };
}

export default function EditHoldingModal({ holding, isOpen, onClose, onSave, view, unsaved }: EditHoldingModalProps) {
  // Mounted fresh (keyed by holding id) for every edit, so state is seeded
  // once from the holding instead of copied in by an effect.
  const [before] = useState(() => formValuesOf(holding));
  const [values, setValues] = useState(unsaved?.values ?? before);
  const [loading, setLoading] = useState(false);
  useFocusAfterBusy(loading);
  const [error, setError] = useState<HoldingFormError | null>(unsaved ? { field: null, message: unsaved.message } : null);
  const errorId = useId();
  const failedAttemptsRef = useRef<HoldingFormValues[]>(unsaved?.failed ?? []);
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
    const failed = [...failedAttemptsRef.current, values];
    const problem = await onSave(holding.id, updates, () =>
      mountedRef.current ? null : { kind: "edit", holding, values, failed, updates }
    );
    setLoading(false);
    if (problem) {
      failedAttemptsRef.current = failed;
      setError({ field: null, message: problem });
    } else if (mountedRef.current) onClose();
  };

  if (!isOpen) return null;

  const { title, detail } = holdingNameParts(holding);

  return (
    <Dialog open={isOpen} onClose={onClose} title="Edit Holding" initialFocusRef={quantityRef}>
      <form onSubmit={handleSubmit} className="p-4 space-y-4">
        {/* Product Display (read-only) */}
        <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-lg">
          <ProductThumb imageUrl={holding.products?.image_url} className="h-12 w-12" />
          <div className="min-w-0">
            <p className="font-medium text-slate-900">{title}</p>
            <p className="text-sm text-slate-500">{detail}</p>
          </div>
        </div>

        <HoldingFields
          values={values}
          onChange={(change) => {
            setValues((current) => ({ ...current, ...change }));
            setError((current) => withoutCorrected(current, change));
          }}
          error={error}
          errorId={errorId}
          view={view}
          storedDate={before.date}
          quantityRef={quantityRef}
        />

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
            {loading ? "Saving…" : "Save Changes"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
