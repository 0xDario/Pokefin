import { useSyncExternalStore } from "react";

/**
 * `window.location.search` as a React external store, plus a debounced,
 * navigation-free URL writer. Used by /prices (ProductPrices) and /market
 * (MarketView).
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
 * - `watchLinkClicks` sees a click on a link to the same page;
 * - `reportRouterSearch` sees any other App Router navigation. It is called by
 *   <LocationSearchSignal/>. Next.js writes the URL for its own navigations
 *   (router.push) through the unpatched history API, which fires no DOM
 *   event, so without that signal this store would go stale.
 *
 * Echoes: Next.js 16 turns each `history.replaceState(null, ...)` into an
 * ACTION_RESTORE transition, and when that transition commits its
 * HistoryUpdater writes the URL again. On a busy main thread the restore for
 * write N can commit after write N+1, briefly putting the older query back in
 * the address bar. Those echoes are ours, not navigations: while any are
 * outstanding the store reports our latest write instead of the address bar,
 * so they can never reset the user's filters. The query of a clicked same-page
 * link and of back/forward is tracked the same way: we already know where the
 * router is going, so its later report is no news.
 */

type Listener = () => void;

const MAX_PENDING_ECHOES = 50;

/** "?a=b" or "", encoded the way the App Router encodes it, so strings compare. */
function normalize(search: string): string {
  const query = new URLSearchParams(search).toString();
  return query ? `?${query}` : "";
}

function readLocationSearch(): string {
  return typeof window === "undefined" ? "" : normalize(window.location.search);
}

const listeners = new Set<Listener>();
// Queries the App Router is on its way to but has not reported yet, oldest
// first. The last one is what the address bar shows or is about to show.
let pendingEchoes: string[] = [];
// The query the App Router last reported, seeded with the one it starts from.
let routerSearch = readLocationSearch();
// Bumped on every URL change that is not one of our writes (a link,
// back/forward, router.push). A pending debounced write is dropped when this
// moves, and consumers re-read the URL even when its query is unchanged.
let navigationCount = 0;
// The page the consumers are on, while there are any. Back/forward changes
// the address bar before React replaces the page; the leaving page must not
// read the next page's query as its own.
let pagePath: string | null = null;
let pageSearch = "";

function emit(): void {
  for (const listener of Array.from(listeners)) listener();
}

/** A navigation of this page to `search` has started. */
function startNavigation(search: string): void {
  pendingEchoes.push(search);
  if (pendingEchoes.length > MAX_PENDING_ECHOES) pendingEchoes.shift();
  navigationCount += 1;
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (window.location.pathname === pagePath) startNavigation(readLocationSearch());
    else navigationCount += 1;
  });
}

function subscribe(listener: Listener): () => void {
  if (listeners.size === 0) {
    pagePath = window.location.pathname;
    if (pendingEchoes.length === 0) routerSearch = readLocationSearch();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      pagePath = null;
      pendingEchoes = [];
    }
  };
}

/** What useLocationSearch() returns in the browser, for use outside render. */
export function getLocationSearch(): string {
  if (pagePath === null || window.location.pathname === pagePath) {
    pageSearch = pendingEchoes.at(-1) ?? readLocationSearch();
  }
  return pageSearch;
}

function getServerSnapshot(): string {
  return "";
}

const getNavigationCount = () => navigationCount;

/**
 * The current query string including its leading "?", or "". Always "" on
 * the server and during hydration.
 */
export function useLocationSearch(): string {
  return useSyncExternalStore(subscribe, getLocationSearch, getServerSnapshot);
}

/**
 * Changes whenever the visitor navigates within the page (a link,
 * back/forward), also when the query stays the same. That happens when a
 * filter has not been written to the URL yet and the visitor clicks a link to
 * the plain page: the URL does not move, but the filter has to go.
 */
export function useNavigationCount(): number {
  return useSyncExternalStore(subscribe, getNavigationCount, getNavigationCount);
}

/**
 * Called by <LocationSearchSignal/> with `useSearchParams().toString()`
 * when it mounts and whenever the App Router's committed query changes. A
 * query we were expecting (the echo of a write, a clicked link) is no news.
 * Neither is the query the router already had: on a prerendered page the
 * signal hydrates after the controls, so its first report can come after the
 * visitor's first change. Anything else is a navigation: consumers re-read the
 * URL and any pending debounced write is dropped.
 */
export function reportRouterSearch(reported: string): void {
  const search = normalize(reported);
  const index = pendingEchoes.indexOf(search);
  const known = search === routerSearch;
  routerSearch = search;
  if (index !== -1) {
    pendingEchoes = pendingEchoes.slice(index + 1);
  } else if (!known) {
    pendingEchoes = [];
    navigationCount += 1;
  }
  emit();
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
  const intended = new URLSearchParams(getLocationSearch());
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

/** Address writes that wait while the page renews itself. null: none has to wait. */
let heldWrites: Set<() => void> | null = null;

/**
 * Do `write`, a history.replaceState, now or as soon as the page has renewed
 * itself. During router.refresh() it would throw the answer away, or load the
 * whole page anew when that was made for another query (render-tree.js,
 * dispatchRetryDueToTreeMismatch). FreshFigures.tsx says when.
 */
export function writeAfterRenewal(write: () => void): void {
  if (heldWrites) heldWrites.add(write);
  else write();
}
export function holdAddressWrites(): void {
  heldWrites ??= new Set();
}
export function releaseAddressWrites(): void {
  const held = heldWrites;
  heldWrites = null;
  held?.forEach((write) => write());
}

export type DebouncedSearchWriter = {
  /** Write `ownedQuery` after `delayMs` of quiet; each call restarts the timer. */
  schedule: (ownedQuery: string) => void;
  /** Do a pending write now instead of after the delay. */
  flush: () => void;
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
  let write: (() => void) | null = null;

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    write = null;
    heldWrites?.delete(flush);
  };

  const flush = () => {
    const pendingWrite = write;
    cancel();
    pendingWrite?.();
  };

  const schedule = (ownedQuery: string) => {
    cancel();
    const pathname = window.location.pathname;
    const navigationsAtSchedule = navigationCount;
    write = () => {
      if (
        navigationCount !== navigationsAtSchedule ||
        window.location.pathname !== pathname
      ) {
        return;
      }
      replaceOwnedSearchParams(ownedQuery, ownedKeys);
    };
    timer = setTimeout(() => writeAfterRenewal(flush), delayMs);
  };

  return { schedule, flush, cancel };
}

/**
 * Settle the URL before a clicked link is followed. Returns the cleanup.
 *
 * history.replaceState makes Next.js discard a navigation that is still
 * waiting for its server response. A write that fires after the visitor
 * clicked a product would therefore cancel the click, so the pending write is
 * done first. This also leaves the filters in the history entry for Back.
 *
 * Runs in the capture phase on window: before React hands the click to <Link>.
 */
export function watchLinkClicks(writer: DebouncedSearchWriter): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    // These open the link somewhere else; this page stays as it is.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download")) return;
    if (link.target && link.target !== "_self") return;

    writer.flush();

    const { origin, pathname, search } = window.location;
    const isJumpOnThisPage = link.hash !== "" && link.search === search;
    if (link.origin === origin && link.pathname === pathname && !isJumpOnThisPage) {
      startNavigation(normalize(link.search));
    }
  };
  window.addEventListener("click", onClick, true);
  return () => window.removeEventListener("click", onClick, true);
}

/** Test helper: start over from the current URL. Never call from app code. */
export function resetLocationSearchForTests(): void {
  pendingEchoes = [];
  navigationCount = 0;
  routerSearch = readLocationSearch();
}
