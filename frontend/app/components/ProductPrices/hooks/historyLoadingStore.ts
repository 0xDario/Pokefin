"use client";

import { useSyncExternalStore } from "react";

/**
 * Which products have a price-history request in flight, and whose last one
 * failed.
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
  start: (productId: number) => void;
  finish: (productId: number) => void;
  /** The last request failed, so an empty history says nothing about the product. */
  fail: (productId: number) => void;
  hasFailed: (productId: number) => boolean;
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
      if (loading.has(productId)) return;
      loading.add(productId);
      failed.delete(productId);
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

/** True when `productId`'s last history request failed. Server render: false. */
export function useHasHistoryFailed(store: HistoryLoadingStore, productId: number): boolean {
  return useSyncExternalStore(store.subscribe, () => store.hasFailed(productId), alwaysFalse);
}
