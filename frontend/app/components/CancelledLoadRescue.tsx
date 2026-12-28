"use client";

import { useEffect } from "react";
import { askedAddress } from "../lib/leaving";

/**
 * Gives the page back when the visitor stops it from being left: with Stop or
 * Escape, or by answering "Stay" to the question Seller Tools asks.
 *
 * Next leaves a page for good when the answer to a click is lost or comes from
 * a newer release. It then waits for the end of a page that is still here: the
 * link stays pending, with ProductLoadingScreen over everything, and a second
 * click on it does nothing. When a browser brings a page back from its memory,
 * Next forgets that it wanted to leave (handlePageShow in its app-router.js).
 * It is the same case, so tell it the same.
 *
 * Chrome and Edge report both, Firefox (from 147) only Stop and Escape, and
 * Safari neither: see giveBackUnlessLeft. After Stop in Safari the way on is a
 * link in the header.
 */
export default function CancelledLoadRescue() {
  useEffect(() => {
    if (!("navigation" in window)) return;
    // Not at once: a click that Next can answer ends a slow load too, and is
    // reported in the middle of changing the address.
    const onCancelled = () => {
      clearTimeout(timer);
      timer = setTimeout(giveBack, 0);
    };
    window.navigation.addEventListener("navigateerror", onCancelled);
    return () => {
      forget();
      window.navigation.removeEventListener("navigateerror", onCancelled);
    };
  }, []);

  return null;
}

/** Longer than a page normally takes to arrive after "Leave". */
const STILL_HERE_MS = 4000;

let timer: ReturnType<typeof setTimeout> | undefined;
const forget = () => clearTimeout(timer);
const giveBack = () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

/**
 * Call it from the beforeunload handler that asks "Leave site?". A page that is
 * still here a while after the answer was not left. If the next page is only
 * slow, the visitor sees this one until it comes: the load goes on.
 *
 * Not when another page was asked for since. Such a press frees the page by
 * itself, and giving it back would take away an answer that is still on its way.
 */
export function giveBackUnlessLeft(): void {
  forget();
  const wanted = askedAddress();
  const giveBackIfIdle = () => {
    if (askedAddress() === wanted) giveBack();
  };
  // Two steps, so that the time spent on the question does not count.
  timer = setTimeout(() => { timer = setTimeout(giveBackIfIdle, STILL_HERE_MS); }, 0);
  window.addEventListener("pagehide", forget, { once: true });
}
