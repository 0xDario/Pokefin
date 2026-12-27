/**
 * When the figures on a page are old, and when to look. For pages that stay
 * open for hours and days: FreshFigures.tsx (what the server rendered) and
 * usePortfolioData.ts.
 */

/** The scraper runs every four hours. One load an hour is the most that a tab may cost. */
export const FIGURES_MAX_AGE_MS = 60 * 60_000;
/** After a load that failed, not again on every focus, and seldom while nobody touches the page. */
export const retryGapMs = (isReturn: boolean): number => (isReturn ? 30_000 : 5 * 60_000);
/** Not one long timer: those stand still while a computer sleeps. */
const LOOK_EVERY_MS = 60_000;

export const isOld = (loadedAt: number): boolean => Date.now() - loadedAt >= FIGURES_MAX_AGE_MS;

let loadedAt = Date.now();
/** When the figures of the server's pages were loaded: with the document, or since then. */
export const figuresLoadedAt = (): number => loadedAt;
/** They are being loaded. What the browser fetched before goes with the old ones. */
export function figuresRenewed(): void {
  loadedAt = Date.now();
}

/**
 * Calls back when the visitor returns to the page, and every minute while it is
 * on screen. Never for a page that nobody sees, or without a connection.
 */
export function watchPage(look: (isReturn: boolean) => void): () => void {
  const lookIfSeen = (isReturn: boolean) => {
    if (document.visibilityState === "visible" && navigator.onLine !== false) look(isReturn);
  };
  const onReturn = () => lookIfSeen(true);
  // Back to a page that the browser kept in memory.
  const onPageShow = ({ persisted }: PageTransitionEvent) => {
    if (persisted) onReturn();
  };
  const timer = setInterval(() => lookIfSeen(false), LOOK_EVERY_MS);
  window.addEventListener("focus", onReturn);
  window.addEventListener("online", onReturn);
  // A phone that comes back from another app does not always report a focus.
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    clearInterval(timer);
    window.removeEventListener("focus", onReturn);
    window.removeEventListener("online", onReturn);
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("pageshow", onPageShow);
  };
}
