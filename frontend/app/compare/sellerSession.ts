"use client";

/**
 * What the seller uploaded and chose, kept while this tab is open so that a look
 * at another page does not lose it. In memory on purpose: the file holds the
 * shop's costs, and browser storage would keep those on a shared computer.
 */
import { useSyncExternalStore } from "react";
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
  picks: Picks;
  search: string;
  /** Percent. The last valid number typed. */
  thresholdPct: number;
  usdColumnOn: boolean;
  tab: CompareTabId;
  sorts: {
    comparison: SortState<CompareSortKey>;
    shopifyMargin: SortState<ShopifyMarginSortKey>;
    marketMargin: SortState<MarketMarginSortKey>;
    notCompared: SortState<NotComparedSortKey>;
  };
};

const INITIAL: SellerSession = {
  upload: null,
  picks: {},
  search: "",
  thresholdPct: 5,
  usdColumnOn: false,
  tab: "comparison",
  sorts: {
    comparison: { key: "differencePct", direction: "asc" },
    shopifyMargin: { key: "shopifyMargin", direction: "asc" },
    marketMargin: { key: "marketMargin", direction: "asc" },
    notCompared: { key: "reason", direction: "asc" },
  },
};

let session = INITIAL;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For event handlers only: the server renders every visitor's page from INITIAL. */
export function updateSellerSession(patch: Partial<SellerSession>): void {
  session = { ...session, ...patch };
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

export function setSort<K extends keyof SellerSession["sorts"]>(
  table: K,
  sort: SellerSession["sorts"][K]
): void {
  updateSellerSession({ sorts: { ...session.sorts, [table]: sort } });
}

/** Forget the file and everything that belongs to it. */
export function clearUpload(): void {
  updateSellerSession({ upload: null, picks: {}, search: "", tab: "comparison" });
}

/** Test helper: start as a new visitor. */
export function resetSellerSessionForTests(): void {
  updateSellerSession(INITIAL);
}

export function useSellerSession(): SellerSession {
  return useSyncExternalStore(
    subscribe,
    () => session,
    () => INITIAL
  );
}
