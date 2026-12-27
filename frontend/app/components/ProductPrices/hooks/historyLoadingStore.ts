"use client";

import { useSyncExternalStore } from "react";

/**
 * Which products have a price-history request in flight, and for which the
 * range on screen failed to load.
 *
 * Deliberately NOT React state in useProductData: a state update there
 * re-rendered the whole /prices card list twice per card (F070). A card or
 * table row subscribes to its own product id.
 */
export type HistoryLoadingStore = {
  subscribe: (listener: () => void) => () => void;
  isLoading: (productId: number) => boolean;
  /** Same array identity until the set changes (useSyncExternalStore needs that). */
  getLoadingIds: () => readonly number[];
  /** Also forgets an earlier failure. */
  start: (productId: number) => void;
  finish: (productId: number) => void;
  /** The picked range did not load, so an empty history says nothing about the product. */
  fail: (productId: number, reloadNeeded?: boolean) => void;
  hasFailed: (productId: number) => boolean;
  /** It failed, and only loading the page again helps. */
  needsReload: (productId: number) => boolean;
  /** What was asked for is here after all, from another request. */
  clearFailure: (productId: number) => void;
  getFailedIds: () => number[];
};

const NO_IDS: readonly number[] = Object.freeze([]);

export function createHistoryLoadingStore(): HistoryLoadingStore {
  const loading = new Set<number>();
  /** With whether a reload is needed. */
  const failed = new Map<number, boolean>();
  const listeners = new Set<() => void>();
  let snapshot: readonly number[] = NO_IDS;

  const emit = () => {
    snapshot = loading.size === 0 ? NO_IDS : Array.from(loading);
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isLoading: (productId) => loading.has(productId),
    getLoadingIds: () => snapshot,
    start(productId) {
      const hadFailed = failed.delete(productId);
      if (loading.has(productId) && !hadFailed) return;
      loading.add(productId);
      emit();
    },
    finish(productId) {
      if (!loading.delete(productId)) return;
      emit();
    },
    fail(productId, reloadNeeded = false) {
      if (failed.get(productId) === reloadNeeded) return;
      failed.set(productId, reloadNeeded);
      emit();
    },
    hasFailed: (productId) => failed.has(productId),
    needsReload: (productId) => failed.get(productId) === true,
    clearFailure(productId) {
      if (!failed.delete(productId)) return;
      emit();
    },
    getFailedIds: () => Array.from(failed.keys()),
  };
}

const noopSubscribe = () => () => {};
const alwaysFalse = () => false;

/** True while `productId` has a history request in flight. Server render: false. */
export function useIsHistoryLoading(
  store: HistoryLoadingStore | undefined,
  productId: number
): boolean {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? () => store.isLoading(productId) : alwaysFalse,
    alwaysFalse
  );
}

/** True when the picked range of `productId` did not load. Server render: false. */
export function useHasHistoryFailed(
  store: HistoryLoadingStore | undefined,
  productId: number
): boolean {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? () => store.hasFailed(productId) : alwaysFalse,
    alwaysFalse
  );
}

/** True when `productId` failed and only loading the page again helps. Server render: false. */
export function useIsReloadNeeded(store: HistoryLoadingStore, productId: number): boolean {
  return useSyncExternalStore(store.subscribe, () => store.needsReload(productId), alwaysFalse);
}
