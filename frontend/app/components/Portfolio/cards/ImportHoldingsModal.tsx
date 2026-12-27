"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { decodeCsvBytes } from "../../../compare/shopifyCsv";
import { useCurrency } from "../../../context/CurrencyContext";
import { formatInteger } from "../../../lib/format";
import { whyNotCsv } from "../../../lib/csv";
import { processCollectrImport, type ProcessedImport } from "../../../lib/import";
import { CSV_MAX_BYTES } from "../../../lib/importFile";
import { logCaughtError } from "../../../lib/logger";
import { isReloadNeeded } from "../../../lib/scriptNotLoaded";
import ConfirmDialog from "../../ui/ConfirmDialog";
import Dialog from "../../ui/Dialog";
import FormAlert from "../../ui/FormAlert";
import { useFocusAfterBusy } from "../../ui/useFocusAfterBusy";
import type { HoldingWithProduct } from "../types";
import ImportNotice from "./import/ImportNotice";
import ImportPreview from "./import/ImportPreview";
import ImportSummary from "./import/ImportSummary";
import ImportUpload from "./import/ImportUpload";
import { useImportPreview, type SendRows } from "./import/useImportPreview";

const MAX_MB = CSV_MAX_BYTES / 1024 / 1024;

const RELOAD_NEEDED = "We still couldn't load the product list. Reload the page, then add your file again.";

const PRIMARY =
  "rounded-lg bg-[var(--pf-pokeball)] px-4 py-2 font-medium text-white transition-colors hover:bg-[var(--pf-pokeball-strong)] disabled:opacity-50";
const SECONDARY = "rounded-lg px-4 py-2 text-slate-700 transition-colors hover:bg-slate-100";

interface ImportHoldingsModalProps {
  /** False while an import goes on behind the page. Its notice is shown instead of the dialog. */
  isOpen: boolean;
  /** Closed while the import runs: keep this mounted, with `isOpen` false. */
  onHide: () => void;
  /** Back from the notice to the dialog. */
  onShow: () => void;
  /** Closed for good: unmount this. */
  onClose: () => void;
  /** What the portfolio holds now, to recognise rows that are in it already. */
  holdings: readonly HoldingWithProduct[];
  /** The last attempt to load the holdings failed. */
  outdated: boolean;
  /** Load the holdings again. */
  refresh: () => void;
  onImport: SendRows;
}

type Step = "upload" | "preview" | "complete";

/**
 * Upload, check, done. Closing drops everything, except while the import runs:
 * then it goes on, and a notice on the page says how it ends.
 */
export default function ImportHoldingsModal({
  isOpen,
  onHide,
  onShow,
  onClose,
  holdings,
  outdated,
  refresh,
  onImport,
}: ImportHoldingsModalProps) {
  const { preferredCurrency, exchangeRate } = useCurrency();
  const [step, setStep] = useState<Step>("upload");
  /** Where the visitor wants to go while the list has corrections that would be lost. */
  const [leaving, setLeaving] = useState<"back" | "close" | null>(null);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ProcessedImport | null>(null);
  const preview = useImportPreview(data, holdings, exchangeRate, onImport);
  // The answer got lost, but the holdings show that all rows arrived.
  if (step === "preview" && preview.isAllSaved) {
    setStep("complete");
    preview.clearFailure();
  }
  useFocusAfterBusy(loading || preview.isChecking);
  const uploadButtonRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Each change of view unmounts the button that had the focus. Move it to the
  // new content, so keyboard and screen reader users go on from there. The ref
  // skips the first run, and the second one of React StrictMode.
  const view = preview.progress ? "importing" : step;
  const lastViewRef = useRef(view);
  useEffect(() => {
    if (lastViewRef.current === view) return;
    lastViewRef.current = view;
    const body = bodyRef.current;
    body?.focus();
    // The dialog's scroll area keeps how far the last view was scrolled.
    body?.parentElement?.scrollTo?.(0, 0);
  }, [view]);

  const process = async (content: string) => {
    if (content.length > CSV_MAX_BYTES) {
      setError(`This is too large. The maximum is ${MAX_MB} MB.`);
      return;
    }
    setLoading(true);
    setError(null);
    // The portfolio may have changed in another tab since the page loaded.
    refresh();
    try {
      const result = await processCollectrImport(content, exchangeRate);
      if (result.ok) {
        setData(result.data);
        // Once: what the visitor sees must not change while the preview is open.
        preview.reset(result.data.currency?.value ?? preferredCurrency);
        setStep("preview");
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(
        isReloadNeeded(err)
          ? RELOAD_NEEDED
          : "We couldn't load the product list to match your file. Please try again."
      );
      logCaughtError("collectr_match_failed", err);
    }
    setLoading(false);
  };

  const handleFile = async (file: File) => {
    setError(null);
    if (file.size > CSV_MAX_BYTES) {
      setError(`This file is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). The maximum is ${MAX_MB} MB.`);
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      setError("Your browser could not open the file. Check that it still exists, then choose it again.");
      logCaughtError("collectr_file_unreadable", err);
      return;
    }
    // By its content: phones give a CSV file all sorts of types.
    const notCsv = whyNotCsv(bytes);
    if (notCsv) setError(notCsv);
    else await process(decodeCsvBytes(bytes));
  };

  const handleImport = async () => {
    if (await preview.run()) setStep("complete");
  };

  // At once: while the question is open, the page behind it cannot take the focus.
  const closeQuestion = () => flushSync(() => setLeaving(null));
  const go = (to: "back" | "close") => {
    closeQuestion();
    if (to === "back") setStep("upload");
    else onClose();
  };
  const leave = (to: "back" | "close") => (view === "preview" && preview.isChanged ? setLeaving(to) : go(to));

  const footer = {
    upload: (
      <button type="button" onClick={onClose} className={SECONDARY}>
        Cancel
      </button>
    ),
    preview: (
      <div className="w-full space-y-3">
        {/* Here and not among the rows: a long list would hide it. */}
        {preview.failure && (
          <FormAlert message={preview.failure} className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700" />
        )}
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => leave("back")}
            disabled={preview.isChecking}
            className={`${SECONDARY} disabled:opacity-50`}
          >
            Back
          </button>
          <button type="button" onClick={handleImport} disabled={preview.isChecking || preview.ticked === 0} className={PRIMARY}>
            {preview.isChecking
              ? "Checking your portfolio…"
              : preview.isRetry
                ? "Try again"
                : `Import ${formatInteger(preview.ticked)} ${preview.ticked === 1 ? "row" : "rows"}`}
          </button>
        </div>
      </div>
    ),
    importing: null,
    complete: (
      <>
        {preview.result.failed.length > 0 && (
          <button type="button" onClick={() => setStep("preview")} className={SECONDARY}>
            Back to the list
          </button>
        )}
        <button
          type="button"
          // Not the second click of a double-click on Import, which can be in the same place.
          onClick={(event) => event.detail < 2 && onClose()}
          className={PRIMARY}
        >
          Done
        </button>
      </>
    ),
  }[view];

  return (
    <>
      {!isOpen && <ImportNotice view={view} preview={preview} onShow={onShow} onClose={() => leave("close")} />}
      <Dialog
        open={isOpen}
        onClose={view === "importing" || preview.isChecking ? onHide : () => leave("close")}
        // The dialog changes its size under the pointer, and a click beside it would
        // hide how the import ended.
        closeOnBackdrop={view === "upload" || (view === "preview" && !preview.isChecking)}
        title="Import from Collectr"
        size="lg"
        initialFocusRef={uploadButtonRef}
        footer={footer}
      >
        {/* "relative" keeps the visually hidden texts of the rows inside the scroll area. */}
        <div ref={bodyRef} tabIndex={-1} inert={preview.isChecking} className="relative p-4 focus:outline-hidden">
          {view === "upload" && (
            <ImportUpload
              loading={loading}
              error={error}
              reloadNeeded={error === RELOAD_NEEDED}
              text={text}
              onTextChange={setText}
              onFile={handleFile}
              onSubmitText={() => process(text)}
              uploadButtonRef={uploadButtonRef}
            />
          )}
          {view === "preview" && data && <ImportPreview data={data} preview={preview} outdated={outdated} />}
          {view === "importing" && preview.progress && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <div aria-hidden="true" className="mb-4 h-12 w-12 animate-spin rounded-full border-b-2 border-[var(--pf-pokeball)]"></div>
              <p className="text-slate-600">
                {`Importing ${formatInteger(preview.progress.done)} of ${formatInteger(preview.progress.total)}…`}
              </p>
              <p className="mt-1 text-sm text-slate-500">Keep this page open until it is done.</p>
            </div>
          )}
          {view === "complete" && <ImportSummary result={preview.result} />}
        </div>
      </Dialog>
      {leaving && view === "preview" && (
        <ConfirmDialog
          title="Discard these changes?"
          confirmLabel="Discard changes"
          cancelLabel="Back to the list"
          onConfirm={() => go(leaving)}
          onDismiss={() => {
            closeQuestion();
            // Asked from the notice on the page.
            if (!isOpen) onShow();
          }}
        >
          <p>What you changed in this list is not saved, so it is lost when you leave.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
