"use client";

/**
 * What the seller uploaded and chose, kept until the page is loaded again so that
 * a look at another page does not lose it. In memory on purpose: the file holds the
 * shop's costs, and browser storage would keep those on a shared computer.
 */
import { useSyncExternalStore } from "react";
import { giveBackUnlessLeft } from "../components/CancelledLoadRescue";
import type { SortState } from "../components/SortableTable/SortableTable";
import type { CompareTabId } from "./CompareTabs";
import type {
  CompareSortKey,
  MarketMarginSortKey,
  NotComparedSortKey,
  ShopifyMarginSortKey,
} from "./compareColumns";
import type { Picks } from "./compareMath";
import type { ShopifyRow } from "./shopifyCsv";

export type SellerSession = {
  upload: { fileName: string; rows: ShopifyRow[]; pictureRows: number } | null;
  /** The file is gone because the session ended by itself. */
  wasSignedOut: boolean;
  picks: Picks;
  /** What the last "Say yes to all" chose, so that one click can take it back. */
  acceptedTogether: Readonly<Record<string, number>> | null;
  search: string;
  /** Percent. The last valid number typed. */
  thresholdPct: number;
  usdColumnOn: boolean;
  tab: CompareTabId;
  /** Rows drawn. Kept, so that Back from another page finds the same rows. */
  shownRows: number;
  sorts: {
    comparison: SortState<CompareSortKey>;
    shopifyMargin: SortState<ShopifyMarginSortKey>;
    marketMargin: SortState<MarketMarginSortKey>;
    notCompared: SortState<NotComparedSortKey>;
  };
};

/** Rows drawn at once. A shop can have thousands, and drawing them all freezes the tab. */
export const PAGE_ROWS = 200;

const INITIAL: SellerSession = {
  upload: null,
  wasSignedOut: false,
  picks: {},
  acceptedTogether: null,
  search: "",
  thresholdPct: 5,
  usdColumnOn: false,
  tab: "comparison",
  shownRows: PAGE_ROWS,
  sorts: {
    comparison: { key: "differencePct", direction: "asc" },
    shopifyMargin: { key: "shopifyMargin", direction: "asc" },
    marketMargin: { key: "marketMargin", direction: "asc" },
    notCompared: { key: "reason", direction: "asc" },
  },
};

/** A reload or a closed tab forgets every choice, whichever page of the site it shows. */
function askBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
  giveBackUnlessLeft();
}

let session = INITIAL;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For SessionCover: whether there is a shop's file to hide. */
export const holdsUpload = (): boolean => session.upload !== null;

/** For event handlers only: the server renders every visitor's page from INITIAL. */
export function updateSellerSession(patch: Partial<SellerSession>): void {
  session = { ...session, ...patch };
  // Only while there is something to lose. Adding it twice adds it once.
  if (Object.keys(session.picks).length > 0) window.addEventListener("beforeunload", askBeforeLeaving);
  else window.removeEventListener("beforeunload", askBeforeLeaving);
  listeners.forEach((listener) => listener());
}

/** The seller's decision about one or more rows; undefined takes it back. */
export function setPicks(changes: Record<string, number | null | undefined>): void {
  const picks: Record<string, number | null> = { ...session.picks };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete picks[key];
    else picks[key] = value;
  }
  updateSellerSession({ picks });
}

/** Accept many suggestions at once: ShopifyRow.key to product id. */
export function acceptTogether(choices: Record<string, number>): void {
  updateSellerSession({ picks: { ...session.picks, ...choices }, acceptedTogether: choices });
}

/** Take back the last acceptTogether(), except for rows the seller decided differently since. */
export function undoAcceptTogether(): void {
  const taken = Object.entries(session.acceptedTogether ?? {}).filter(([key, id]) => session.picks[key] === id);
  setPicks(Object.fromEntries(taken.map(([key]) => [key, undefined])));
  updateSellerSession({ acceptedTogether: null });
}

export function setSort<K extends keyof SellerSession["sorts"]>(
  table: K,
  sort: SellerSession["sorts"][K]
): void {
  updateSellerSession({ sorts: { ...session.sorts, [table]: sort } });
}

/** Forget the file and everything that belongs to it. */
export function clearUpload({ wasSignedOut = false } = {}): void {
  updateSellerSession({
    upload: null, wasSignedOut, picks: {}, acceptedTogether: null, search: "", tab: "comparison", shownRows: PAGE_ROWS,
  });
}

/** Test helper: start as a new visitor. */
export function resetSellerSessionForTests(): void {
  updateSellerSession(INITIAL);
}

/** The session. UploadPrivacy forgets the file when the account changes. */
export function useSellerSession(): SellerSession {
  return useSyncExternalStore(
    subscribe,
    () => session,
    () => INITIAL
  );
}
