"use client";

import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "../components/ui/ConfirmDialog";
import FormAlert from "../components/ui/FormAlert";
import { CSV_ACCEPT, whyNotCsv } from "../lib/csv";
import { formatInteger } from "../lib/format";
import { logCaughtError } from "../lib/logger";
import { MAX_FILE_BYTES, decodeCsvBytes, parseShopifyCsv } from "./shopifyCsv";
import { PAGE_ROWS, clearUpload, updateSellerSession, type SellerSession } from "./sellerSession";

/** Chooses or receives the Shopify export and reads it. A file that cannot be read changes nothing. */
export default function UploadBox({ upload, wasSignedOut, picks }: Pick<SellerSession, "upload" | "wasSignedOut" | "picks">) {
  const [error, setError] = useState<{ fileName: string; message: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const choices = Object.keys(picks).length;
  // Signed out in another tab: the file went without an answer.
  if (isRemoving && !upload) setIsRemoving(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const read = async (file: File) => {
    const fail = (message: string) => setError({ fileName: file.name, message });
    if (file.size > MAX_FILE_BYTES) {
      fail("The file is larger than 20 MB. Export fewer products at a time.");
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (err: unknown) {
      logCaughtError("compare_file_unreadable", err);
      fail("Your browser could not open the file. Check that it still exists, then choose it again.");
      return;
    }
    const notCsv = whyNotCsv(bytes);
    if (notCsv) {
      fail(notCsv);
      return;
    }
    const { rows, pictureRows, error: problem } = parseShopifyCsv(decodeCsvBytes(bytes));
    if (problem) {
      fail(problem);
      return;
    }
    setError(null);
    updateSellerSession({
      upload: { fileName: file.name, rows, pictureRows },
      wasSignedOut: false,
      acceptedTogether: null,
      search: "",
      shownRows: PAGE_ROWS,
    });
  };

  const readChosen = () => {
    const input = inputRef.current;
    const file = input?.files?.[0];
    if (!input || !file) return;
    void read(file);
    // So a corrected file under the same name counts as a change.
    input.value = "";
  };
  const remove = () => {
    setIsRemoving(false);
    setError(null);
    clearUpload();
    // The button that was pressed goes away with the file.
    inputRef.current?.focus();
  };
  // A file can be chosen before the page's scripts are here to notice.
  useEffect(readChosen, []);

  return (
    <div className="space-y-2">
      <label
        onDragOver={(event) => {
          // Without this the browser would leave the page to open the file.
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void read(file);
        }}
        className={`relative flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-dashed px-4 py-5 text-sm text-slate-600 transition hover:border-slate-500 focus-within:ring-2 focus-within:ring-[var(--pf-pokeblue)] ${
          dragging ? "border-[var(--pf-pokeblue)] bg-slate-50" : "border-slate-400 bg-white"
        }`}
      >
        <span className="font-semibold text-slate-900">Upload Shopify CSV</span>
        <span className="break-all text-xs">{upload?.fileName ?? "Choose products_export.csv"}</span>
        <input
          ref={inputRef}
          type="file"
          accept={CSV_ACCEPT}
          className="sr-only"
          onChange={readChosen}
        />
      </label>
      {wasSignedOut && (
        <FormAlert
          message="Your session ended, so we removed your file and the choices you made. Choose the file again to go on."
          className="text-sm font-medium text-amber-800"
        />
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <p className="break-all font-semibold">{`Could not use ${error.fileName}`}</p>
          <FormAlert message={error.message} className="mt-1" />
        </div>
      )}
      <p className="text-xs text-slate-600">
        In Shopify, open Products and choose Export. The file is read in your browser and is not sent
        to us. It stays until you reload or close this page, or sign out.
        {upload && (
          <>
            {" "}
            <button
              type="button"
              onClick={() => (choices > 0 ? setIsRemoving(true) : remove())}
              className="font-semibold text-[var(--pf-pokeblue)] underline underline-offset-2 hover:no-underline"
            >
              Remove the file
            </button>
          </>
        )}
      </p>
      {isRemoving && (
        <ConfirmDialog
          title="Remove the file?"
          confirmLabel="Remove the file"
          cancelLabel="Keep the file"
          fallbackFocusRef={inputRef}
          onConfirm={remove}
          onDismiss={() => setIsRemoving(false)}
        >
          <p>
            {`You decided about ${formatInteger(choices)} ${choices === 1 ? "row" : "rows"}. ${
              choices === 1 ? "That choice goes" : "Those choices go"
            } with the file. To keep ${choices === 1 ? "it" : "them"}, upload a corrected file without removing this one.`}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
