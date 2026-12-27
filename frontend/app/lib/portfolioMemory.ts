/**
 * What the portfolio knows outside its page: how it was last shown, and which
 * changes could not be saved. In memory only, for one account, and gone when that
 * account signs out (UploadPrivacy): the next person at this computer must not
 * see it, not even for a moment.
 */
import { useSyncExternalStore } from "react";
import type { AddDraft, EditDraft } from "../components/Portfolio/cards/holdingForm";
import type {
  HoldingSort,
  HoldingWithProduct,
  PortfolioHistoryPoint,
  PortfolioPayload,
  PortfolioTimeframe,
} from "../components/Portfolio/types";
import type { PortfolioApiError } from "./portfolioApi";

/**
 * Non-empty history already computed for this portfolio and this exact
 * holdings array, by timeframe, so going back to a range already viewed is
 * instant (F144 verifier). Any change to holdings (add, edit, delete,
 * refresh) produces a new array and so invalidates every entry.
 */
export type HistoryCache = {
  portfolioId: number;
  holdings: HoldingWithProduct[];
  byTimeframe: Partial<Record<PortfolioTimeframe, PortfolioHistoryPoint[]>>;
};

/** As last shown, so that Back from a product finds the list as it was, at once and at its full height. */
export type KeptPortfolio = {
  userId: string;
  data: PortfolioPayload;
  historyCache: HistoryCache | null;
  timeframe: PortfolioTimeframe;
  sort: HoldingSort;
};

let kept: KeptPortfolio | null = null;

export const getKeptPortfolio = (userId: string | null): KeptPortfolio | null =>
  kept !== null && kept.userId === userId ? kept : null;

export function keepPortfolio(portfolio: KeptPortfolio): void {
  kept = portfolio;
}

/** A failed change with what the visitor had typed, for when the dialog that would have said so is gone. */
export type LeftChange =
  | ({ kind: "add" } & AddDraft)
  | ({ kind: "edit" } & EditDraft)
  | { kind: "delete"; holding: HoldingWithProduct };

export type UnsavedChange = LeftChange & {
  /** Of the save that failed: a higher one was sent later. */
  id: number;
  userId: string;
  /** What the dialog would have said. */
  message: string;
  reason: PortfolioApiError["reason"];
};

let unsaved: readonly UnsavedChange[] = [];
const NOTHING_UNSAVED: readonly UnsavedChange[] = [];
let lastSave = 0;
type WorkedSave = { id: number; isSameChange: (failed: LeftChange) => boolean };
/** In the order of their answers. */
let worked: WorkedSave[] = [];
/** Goes up when everything is forgotten: a save from before that may change nothing here. */
let forgotten = 0;
const listeners = new Set<() => void>();

function showUnsaved(next: readonly UnsavedChange[]): void {
  unsaved = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether the visitor has made the failed change again. Of two edits, only the
 * later one says what they want. The same holding added twice was meant once,
 * whichever of the two worked: from the notice about the other one it would be
 * added a second time.
 */
const isSettledBy = (failed: LeftChange, failedId: number, { id, isSameChange }: WorkedSave) =>
  (failed.kind === "add" || id > failedId) && isSameChange(failed);

/** Only ever one account's: another one that signs in empties the list. */
export function useUnsavedChanges(userId: string | null): readonly UnsavedChange[] {
  const all = useSyncExternalStore(subscribe, () => unsaved, () => NOTHING_UNSAVED);
  return all.some((change) => change.userId !== userId) ? NOTHING_UNSAVED : all;
}

/** Whether a change is waiting here to be saved again. */
export const holdsUnsavedChanges = (): boolean => unsaved.length > 0;

/** The visitor has seen it. */
export function dropUnsavedChange(id: number): void {
  showUnsaved(unsaved.filter((change) => change.id !== id));
}

export type HoldingsChange = (holdings: HoldingWithProduct[]) => HoldingWithProduct[];
type OpenPage = { userId: string; change: (change: HoldingsChange) => void; reload: () => void };
const openPages = new Set<OpenPage>();

/** The page on screen, which gets the answers to all saves of its account. */
export function openPortfolio(page: OpenPage): () => void {
  openPages.add(page);
  return () => void openPages.delete(page);
}

/**
 * For the answer to a save, which can arrive when the page that sent it is gone,
 * or replaced by another: visitors leave and come back while it runs.
 */
export function portfolioOf(userId: string) {
  const startedAt = forgotten;
  lastSave += 1;
  const id = lastSave;
  const workedBefore = worked.length;
  const pages = () => [...openPages].filter((page) => page.userId === userId);
  return {
    change(change: HoldingsChange) {
      if (kept?.userId === userId) {
        kept = { ...kept, data: { ...kept.data, holdings: change(kept.data.holdings) } };
      }
      for (const page of pages()) page.change(change);
    },
    reload() {
      for (const page of pages()) page.reload();
    },
    /** This save worked. It settles the same change in another save, which failed before or fails later. */
    settle(isSameChange: WorkedSave["isSameChange"]) {
      if (forgotten !== startedAt) return;
      const save = { id, isSameChange };
      worked.push(save);
      showUnsaved(unsaved.filter((change) => !isSettledBy(change, change.id, save)));
    },
    leaveUnsaved(left: LeftChange, { message, reason }: Pick<UnsavedChange, "message" | "reason">) {
      if (forgotten !== startedAt) return;
      if (worked.slice(workedBefore).some((save) => isSettledBy(left, id, save))) return;
      showUnsaved([...unsaved, { ...left, id, userId, message, reason }]);
    },
  };
}

export function forgetPortfolio(): void {
  kept = null;
  forgotten += 1;
  worked = [];
  if (unsaved.length > 0) showUnsaved(NOTHING_UNSAVED);
}
