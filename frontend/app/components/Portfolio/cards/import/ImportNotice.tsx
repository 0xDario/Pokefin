import { formatInteger } from "../../../../lib/format";
import { importRunText, type ImportRun } from "../../../../lib/importRun";
import type { ImportPreviewState } from "./useImportPreview";

interface ImportNoticeProps {
  view: "upload" | "preview" | "importing" | "complete";
  preview: ImportPreviewState;
  onShow: () => void;
  onClose: () => void;
}

const BUTTON =
  "rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50";

/** On the page, for an import whose dialog was closed while it ran: how far it is, and how it ended. */
export default function ImportNotice({ view, preview, onShow, onClose }: ImportNoticeProps) {
  const { progress, failure, result, isChecking } = preview;
  const { imported, failed } = result;
  const isRunning = view === "importing" || isChecking;
  const isClean = view === "complete" && failed.length === 0;
  const total = imported + failed.length;
  const text = progress
    ? `Importing ${formatInteger(progress.done)} of ${formatInteger(progress.total)}… Keep this page open until it is done.`
    : isChecking
      ? "Checking your portfolio… Keep this page open until the import is done."
    : (failure ??
      (isClean
        ? `Import complete. ${formatInteger(imported)} ${imported === 1 ? "holding" : "holdings"} added to your portfolio.`
        : `${formatInteger(imported)} of ${formatInteger(total)} ${total === 1 ? "row was" : "rows were"} imported. ${formatInteger(failed.length)} failed.`));

  return (
    <Notice
      text={text}
      isWarning={!isRunning && !isClean}
      onShow={isClean ? undefined : onShow}
      showLabel={isRunning ? "Show" : "See the rows"}
      onClose={isRunning ? undefined : onClose}
    />
  );
}

/** The same for an import whose dialog is gone, because the visitor left the page or the session ended. */
export function LeftImportNotice({ run, onClose }: { run: ImportRun; onClose: () => void }) {
  const isWarning = run.end !== null && (run.end.problem !== null || run.failed > 0);
  return <Notice text={importRunText(run)} isWarning={isWarning} onClose={run.end ? onClose : undefined} />;
}

interface NoticeProps {
  text: string;
  isWarning: boolean;
  onShow?: () => void;
  showLabel?: string;
  onClose?: () => void;
}

function Notice({ text, isWarning, onShow, showLabel, onClose }: NoticeProps) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
        isWarning ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-700"
      }`}
    >
      {/* Stays mounted from the start to the end, so that screen readers announce the change. */}
      <p role="status" className="min-w-0 flex-1 basis-60 break-words">
        {text}
      </p>
      <div className="flex gap-2">
        {onShow && (
          <button type="button" onClick={onShow} className={BUTTON}>
            <span>{showLabel}</span>
            <span className="sr-only"> of the import</span>
          </button>
        )}
        {onClose && (
          <button type="button" onClick={onClose} className={BUTTON}>
            Close<span className="sr-only"> this message</span>
          </button>
        )}
      </div>
    </div>
  );
}
