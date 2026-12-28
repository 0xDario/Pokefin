/**
 * How far each account's last import in this tab is, or how it ended. Kept outside the
 * portfolio page: the import goes on when the visitor leaves the page, and
 * stops when the session ends, and in both cases the dialog that would have
 * said so is gone. By account, because an answer for one can still arrive when
 * another is signed in.
 */
import { useSyncExternalStore } from "react";
import { giveBackUnlessLeft } from "../components/CancelledLoadRescue";
import { formatInteger } from "./format";
import type { PortfolioApiError } from "./portfolioApi";
import type { ImportRowResult } from "./portfolioInput";

export type ImportRun = {
  userId: string;
  /** Rows the visitor asked for, and which of them are known to be saved or to have failed. */
  total: number;
  saved: number;
  failed: number;
  /** Null while it runs. `problem`: what stopped it before every row had an answer. */
  end: { problem: PortfolioApiError | null } | null;
};

const runs = new Map<string, ImportRun>();
let endings = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Whichever page of the site it shows by then. */
function askBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
  giveBackUnlessLeft();
}

function show(run: ImportRun): void {
  runs.set(run.userId, run);
  // Only while there is something to stop. Adding it twice adds it once.
  if ([...runs.values()].some(({ end }) => end === null)) window.addEventListener("beforeunload", askBeforeLeaving);
  else window.removeEventListener("beforeunload", askBeforeLeaving);
  notify();
}

/** Starts when the visitor presses Import, before it is known which rows need to be sent. */
export function startImportRun(userId: string, total: number) {
  let run: ImportRun = { userId, total, saved: 0, failed: 0, end: null };
  let isSent = false;
  show(run);
  return {
    /** The others turned out to be saved by an earlier attempt whose answer was lost. */
    sends(rows: number) {
      isSent = true;
      run = { ...run, saved: total - rows };
      show(run);
    },
    answered(results: ImportRowResult[]) {
      const failed = results.filter(({ status }) => status === "error").length;
      run = { ...run, saved: run.saved + results.length - failed, failed: run.failed + failed };
      show(run);
    },
    ended(problem: PortfolioApiError | null) {
      // Another account's page loads by itself. Asking for this one's holdings
      // would be refused, and that refusal says that nothing was changed.
      if (isSent && problem?.reason !== "accountChanged") endings += 1;
      run = { ...run, end: { problem } };
      show(run);
    },
  };
}

/** The visitor has seen how it ended. */
export function clearImportRun(userId: string): void {
  if (runs.delete(userId)) notify();
}

/** Whether an import still runs here, or ended without the visitor having seen how. */
export const holdsImportRun = (): boolean => runs.size > 0;

/** The last import of this account in this tab, or null. */
export function useImportRun(userId: string | null): ImportRun | null {
  const read = () => (userId === null ? null : (runs.get(userId) ?? null));
  return useSyncExternalStore(subscribe, read, () => null);
}

/** Goes up when an import that sent rows ends: what was loaded before that is out of date. */
export const useImportEndings = (): number => useSyncExternalStore(subscribe, () => endings, () => 0);

const IMPORT_AGAIN = "Import the file again to add what is missing. Rows you already have are recognised.";

/** For a visitor whose dialog, with its list of rows, is gone. */
export function importRunText({ total, saved, failed, end }: ImportRun): string {
  const of = `${formatInteger(saved)} of ${formatInteger(total)}`;
  if (end === null) {
    return `Importing ${formatInteger(saved + failed)} of ${formatInteger(total)}… Keep Pokéfin open until it is done.`;
  }
  const { problem } = end;
  if (problem === null) {
    if (failed === 0) {
      return `Import complete. ${formatInteger(saved)} ${saved === 1 ? "holding" : "holdings"} added to your portfolio.`;
    }
    return `${of} ${total === 1 ? "row was" : "rows were"} imported. ${formatInteger(failed)} failed. Import the file again to see which. Rows you already have are recognised.`;
  }
  const start = `Your import stopped early: ${of} ${total === 1 ? "row was" : "rows were"} saved.`;
  const why = {
    signedOut: "Your session had ended.",
    accountChanged: "Another account had signed in in this browser.",
    unclear: "Then we got no answer, so a few more may be saved.",
    refused: `The reason: ${problem.message}`,
    gone: "",
  }[problem.reason];
  return `${start} ${why} ${IMPORT_AGAIN}`;
}
