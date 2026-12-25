"use client";

import { useSyncExternalStore } from "react";

/**
 * Which products have a price-history request in flight, and for which the
 * range on screen failed to load.
 *
 * Deliberately NOT React state in useProductData: a state update there
 * re-rendered the whole /prices card list twice per card (F070). Components
 * subscribe to exactly what they show: a card to its own id
 * (useIsHistoryLoading), MarketView to the whole list (useLoadingProductIds).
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
  fail: (productId: number) => void;
  hasFailed: (productId: number) => boolean;
  /** What was asked for is here after all, from another request. */
  clearFailure: (productId: number) => void;
  getFailedIds: () => number[];
};

const NO_IDS: readonly number[] = Object.freeze([]);

export function createHistoryLoadingStore(): HistoryLoadingStore {
  const loading = new Set<number>();
  const failed = new Set<number>();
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
    fail(productId) {
      if (failed.has(productId)) return;
      failed.add(productId);
      emit();
    },
    hasFailed: (productId) => failed.has(productId),
    clearFailure(productId) {
      if (!failed.delete(productId)) return;
      emit();
    },
    getFailedIds: () => Array.from(failed),
  };
}

const noopSubscribe = () => () => {};
const alwaysFalse = () => false;
const noIds = () => NO_IDS;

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

/** Every product with a request in flight. Re-renders the caller on any change. */
export function useLoadingProductIds(store: HistoryLoadingStore): readonly number[] {
  return useSyncExternalStore(store.subscribe, store.getLoadingIds, noIds);
}
