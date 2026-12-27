import { type RefObject, useLayoutEffect, useState } from "react";
import { type CardHeights, getCardHeights, rememberCardHeights } from "../utils/cardHeights";

/**
 * Back from a product: the cards inside `rootRef` take the height they had, so
 * the scroll position the browser restores shows the same cards. No longer true
 * once the page has another width.
 */
export function useCardHeights(rootRef: RefObject<HTMLElement | null>): CardHeights {
  const [cardHeights, setCardHeights] = useState(getCardHeights);
  useLayoutEffect(() => {
    const root = rootRef.current;
    // Phones also resize when their address bar slides away; same heights then.
    const onResize = () => setCardHeights(getCardHeights);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (root) rememberCardHeights(root);
    };
  }, [rootRef]);
  // Firefox goes back to that position when the cards are there, but no longer
  // once it has kept one of them in its place on screen while the first cards
  // came to life. So it does not do that for the first moment.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || getCardHeights().size === 0) return;
    const keepInPlace = () => root.style.removeProperty("overflow-anchor");
    root.style.setProperty("overflow-anchor", "none");
    const timer = setTimeout(keepInPlace, 1000);
    return () => {
      clearTimeout(timer);
      keepInPlace();
    };
  }, [rootRef]);
  return cardHeights;
}
