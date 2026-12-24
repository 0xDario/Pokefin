/**
 * The height every /prices card had when the visitor left the page.
 *
 * Cards off screen are not laid out (content-visibility, see globals.css).
 * The browser remembers the real height of cards it has shown, but only while
 * they are in the page. On Back they are new elements, and with one average
 * height for all of them the page would scroll to a different card than the
 * one that was clicked. Lives as long as the tab does; a reload starts empty.
 */

export type CardHeights = ReadonlyMap<string, number>;

const NONE: CardHeights = new Map();

let measuredAtWidth = 0;
let measured = NONE;

/** Without scrollbar, and unlike innerWidth unaffected by pinch zoom. */
const pageWidth = () => document.documentElement.clientWidth;

/** Records the current height of every card inside `root`. */
export function rememberCardHeights(root: HTMLElement): void {
  // Heights from another view of the page (its own keys) stay.
  const heights = new Map(getCardHeights());
  root.querySelectorAll<HTMLElement>("[data-height-key]").forEach((card) => {
    const { height } = card.getBoundingClientRect();
    if (height > 0) heights.set(card.dataset.heightKey!, height);
  });
  measured = heights;
  measuredAtWidth = pageWidth();
}

/**
 * The recorded heights, or none when the page has another width now. The same
 * object until the next recording, so it is safe as React state.
 */
export function getCardHeights(): CardHeights {
  if (typeof window === "undefined" || pageWidth() !== measuredAtWidth) return NONE;
  return measured;
}
