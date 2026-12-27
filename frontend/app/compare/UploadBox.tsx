"use client";

import { useEffect, useRef, useState } from "react";
import FormAlert from "../components/ui/FormAlert";
import { logCaughtError } from "../lib/logger";
import { MAX_FILE_BYTES, decodeCsvBytes, parseShopifyCsv } from "./shopifyCsv";
import { PAGE_ROWS, clearUpload, updateSellerSession, type SellerSession } from "./sellerSession";

/** Chooses or receives the Shopify export and reads it. A file that cannot be read changes nothing. */
export default function UploadBox({ upload }: { upload: SellerSession["upload"] }) {
  const [error, setError] = useState<{ fileName: string; message: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const read = async (file: File) => {
    const fail = (message: string) => setError({ fileName: file.name, message });
    if (file.size > MAX_FILE_BYTES) {
      fail("The file is larger than 20 MB. Export fewer products at a time.");
      return;
    }
    let text: string;
    try {
      text = decodeCsvBytes(new Uint8Array(await file.arrayBuffer()));
    } catch (err: unknown) {
      logCaughtError("compare_file_unreadable", err);
      fail("Your browser could not open the file. Check that it still exists, then choose it again.");
      return;
    }
    const { rows, pictureRows, error: problem } = parseShopifyCsv(text);
    if (problem) {
      fail(problem);
      return;
    }
    setError(null);
    updateSellerSession({
      upload: { fileName: file.name, rows, pictureRows },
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
          accept=".csv,text/csv"
          className="sr-only"
          onChange={readChosen}
        />
      </label>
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
              onClick={() => {
                setError(null);
                clearUpload();
                // This button goes away with the file.
                inputRef.current?.focus();
              }}
              className="font-semibold text-[var(--pf-pokeblue)] underline underline-offset-2 hover:no-underline"
            >
              Remove the file
            </button>
          </>
        )}
      </p>
    </div>
  );
}
