"use client";

import { useEffect } from "react";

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
 * Chrome, Edge and Firefox (from 147) report it. Safari does not: there the
 * way on is a link in the header.
 */
export default function CancelledLoadRescue() {
  useEffect(() => {
    if (!("navigation" in window)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not at once: a click that Next can answer ends a slow load too, and is
    // reported in the middle of changing the address.
    const onCancelled = () => {
      clearTimeout(timer);
      timer = setTimeout(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })), 0);
    };
    window.navigation.addEventListener("navigateerror", onCancelled);
    return () => {
      clearTimeout(timer);
      window.navigation.removeEventListener("navigateerror", onCancelled);
    };
  }, []);

  return null;
}
