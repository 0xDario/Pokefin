import { useSyncExternalStore } from "react";

/**
 * `window.location.search` as a React external store, plus a debounced,
 * navigation-free URL writer. Used by /prices (ProductPrices).
 *
 * Why not `useSearchParams()` from next/navigation: in a statically
 * prerendered route it throws a client-side-rendering bailout, so everything
 * up to the nearest <Suspense> is left out of the static HTML. That is what
 * kept the whole /prices catalog out of the prerendered page (F012).
 * `useSyncExternalStore` with a server snapshot of "" renders URL-independent
 * defaults on the server and during hydration, then re-renders with the real
 * query string right after hydration, with no hydration mismatch.
 *
 * Consumers re-read the URL when:
 * - the browser fires `popstate` (back/forward);
 * - `replaceOwnedSearchParams` writes the URL (our own filter changes);
 * - `reportRouterSearch` sees an App Router navigation. It is called by
 *   <LocationSearchSignal/>. Next.js writes the URL for its own navigations
 *   (a <Link> to the same page with a different query, router.push) through
 *   the unpatched history API, which fires no DOM event, so without that
 *   signal this store would go stale.
 *
 * Echoes: Next.js 16 turns each `history.replaceState(null, ...)` into an
 * ACTION_RESTORE transition, and when that transition commits its
 * HistoryUpdater writes the URL again. On a busy main thread the restore for
 * write N can commit after write N+1, briefly putting the older query back in
 * the address bar. Those echoes are ours, not navigations: while any are
 * outstanding the store reports our latest write instead of the address bar,
 * so they can never reset the user's filters.
 */

type Listener = () => void;

const listeners = new Set<Listener>();
// Search strings ("?a=b" or "") written by replaceOwnedSearchParams whose
// App Router echo has not been seen yet, oldest first.
let pendingEchoes: string[] = [];
// Bumped on every URL change we did not make (back/forward, App Router
// navigation). A pending debounced write is dropped when this moves.
let externalChangeCount = 0;
const MAX_PENDING_ECHOES = 50;

function emit(): void {
  for (const listener of Array.from(listeners)) listener();
}

function handleExternalChange(): void {
  pendingEchoes = [];
  externalChangeCount += 1;
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", handleExternalChange);
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): string {
  return pendingEchoes.length > 0
    ? pendingEchoes[pendingEchoes.length - 1]
    : window.location.search;
}

function getServerSnapshot(): string {
  return "";
}

/**
 * The current query string including its leading "?", or "". Always "" on
 * the server and during hydration.
 */
export function useLocationSearch(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * Called by <LocationSearchSignal/> with `useSearchParams().toString()`
 * whenever the App Router's committed query changes. Either it is the echo of
 * one of our own writes (ignored), or it is a navigation (consumers re-read
 * the URL and any pending debounced write is dropped).
 */
export function reportRouterSearch(routerSearch: string): void {
  const search = routerSearch ? `?${routerSearch}` : "";
  const index = pendingEchoes.indexOf(search);
  if (index === -1) {
    handleExternalChange();
    return;
  }
  pendingEchoes = pendingEchoes.slice(index + 1);
  if (pendingEchoes.length === 0) emit();
}

/**
 * Replace the `ownedKeys` of the current URL's query with `ownedQuery`
 * (a URLSearchParams string holding only non-default owned values), keeping
 * every other key (utm_source and friends) and the hash. No navigation and no
 * network request: Next.js 16 patches history.replaceState so a call with a
 * non-Next state object dispatches ACTION_RESTORE, which rebuilds the router
 * state from the same tree (node_modules/next/dist/client/components/
 * app-router.js, the replaceState patch).
 *
 * Returns true when the URL changed.
 */
export function replaceOwnedSearchParams(
  ownedQuery: string,
  ownedKeys: readonly string[]
): boolean {
  const intended = new URLSearchParams(getSnapshot());
  const next = new URLSearchParams(intended);
  for (const key of ownedKeys) next.delete(key);
  new URLSearchParams(ownedQuery).forEach((value, key) => {
    next.append(key, value);
  });

  const nextQuery = next.toString();
  if (nextQuery === intended.toString()) return false;

  const nextSearch = nextQuery ? `?${nextQuery}` : "";
  pendingEchoes.push(nextSearch);
  if (pendingEchoes.length > MAX_PENDING_ECHOES) pendingEchoes.shift();

  const { pathname, hash } = window.location;
  window.history.replaceState(null, "", `${pathname}${nextSearch}${hash}`);
  emit();
  return true;
}

export type DebouncedSearchWriter = {
  /** Write `ownedQuery` after `delayMs` of quiet; each call restarts the timer. */
  schedule: (ownedQuery: string) => void;
  /** Drop any pending write. Safe to call at any time. */
  cancel: () => void;
};

/**
 * Debounce replaceOwnedSearchParams. A pending write is dropped when the URL
 * changes under it (back/forward, a <Link>, leaving the page): the
 * navigation's URL wins and is never overwritten with stale state.
 */
export function createDebouncedSearchWriter(
  ownedKeys: readonly string[],
  delayMs: number
): DebouncedSearchWriter {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (ownedQuery: string) => {
    cancel();
    const pathname = window.location.pathname;
    const changesAtSchedule = externalChangeCount;
    timer = setTimeout(() => {
      timer = null;
      if (
        externalChangeCount !== changesAtSchedule ||
        window.location.pathname !== pathname
      ) {
        return;
      }
      replaceOwnedSearchParams(ownedQuery, ownedKeys);
    }, delayMs);
  };

  return { schedule, cancel };
}

/** Test helper: forget outstanding echoes. Never call from app code. */
export function resetLocationSearchForTests(): void {
  pendingEchoes = [];
  externalChangeCount = 0;
}
