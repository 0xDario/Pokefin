"use client";

import { useId, useRef, type RefObject } from "react";
import { CSV_ACCEPT } from "../../../../lib/csv";
import FormAlert from "../../../ui/FormAlert";

interface ImportUploadProps {
  loading: boolean;
  error: string | null;
  /** The error is one that only a reload helps against. */
  reloadNeeded: boolean;
  text: string;
  onTextChange: (text: string) => void;
  onFile: (file: File) => void;
  onSubmitText: () => void;
  uploadButtonRef: RefObject<HTMLButtonElement | null>;
}

/** Takes the file, or its text. */
export default function ImportUpload({
  loading,
  error,
  reloadNeeded,
  text,
  onTextChange,
  onFile,
  onSubmitText,
  uploadButtonRef,
}: ImportUploadProps) {
  const pasteId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-6">
      <p className="text-slate-600">
        Export your collection from Collectr as a CSV file and choose it here. We read the sealed
        Pokémon products of every portfolio in it, and you check the matches before anything is saved.
        Single cards and other games are left out.
      </p>

      <div className="space-y-3">
        <input
          ref={fileInputRef}
          type="file"
          accept={CSV_ACCEPT}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Otherwise choosing a corrected file under the same name is no change.
            event.target.value = "";
            if (file) onFile(file);
          }}
          className="hidden"
        />
        <button
          ref={uploadButtonRef}
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={loading}
          className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-8 transition-colors hover:border-[var(--pf-pokeblue)]"
        >
          <svg aria-hidden="true" className="h-8 w-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
          </svg>
          <span className="text-slate-600">{loading ? "Processing…" : "Click to upload CSV file"}</span>
        </button>
        {error && <FormAlert message={error} className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700" />}
        {error && reloadNeeded && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            Reload the page
          </button>
        )}
      </div>

      <div className="flex items-center gap-4">
        <div className="h-px flex-1 bg-slate-200"></div>
        <span className="text-sm text-slate-500">or paste CSV content</span>
        <div className="h-px flex-1 bg-slate-200"></div>
      </div>

      <div>
        <label htmlFor={pasteId} className="sr-only">
          Collectr CSV content
        </label>
        <textarea
          id={pasteId}
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
          placeholder="Paste your Collectr CSV content here…"
          rows={6}
          className="w-full resize-none rounded-lg border border-slate-300 bg-white px-4 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-500 focus:border-transparent focus:ring-2 focus:ring-[var(--pf-pokeblue)]"
        />
        <button
          type="button"
          onClick={onSubmitText}
          disabled={loading || !text.trim()}
          className="mt-2 rounded-lg bg-[var(--pf-pokeball)] px-4 py-2 font-medium text-white transition-colors hover:bg-[var(--pf-pokeball-strong)] disabled:opacity-50"
        >
          {loading ? "Processing…" : "Process CSV"}
        </button>
      </div>
    </div>
  );
}
