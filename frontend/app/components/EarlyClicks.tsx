"use client";

import { useSyncExternalStore } from "react";

// A page is on screen before its scripts are here, a few seconds before on a
// slow connection. A click on a button does nothing until then. What is inside
// an element with an <EarlyClickRecorder /> remembers such clicks, and
// replayEarlyClicks() does them once React runs there.

const subscribeToNothing = () => () => {};

/** False on the server and during hydration, true from the next render on. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
}

// Inline: nothing else runs that early. It listens on window because React
// listens on document as soon as it starts, and swallows a click on a part it
// cannot hydrate yet.
const RECORD_EARLY_CLICKS = `(function(root){root.earlyClicks=[];addEventListener("click",function record(e){if(!root.earlyClicks)removeEventListener("click",record,true);else if(root.contains(e.target))root.earlyClicks.push(e.target)},true)})(document.currentScript.parentElement)`;

/** Put it first in the element whose buttons it should watch. */
export function EarlyClickRecorder() {
  const hydrated = useHydrated();
  if (hydrated) return null;
  return <script dangerouslySetInnerHTML={{ __html: RECORD_EARLY_CLICKS }} />;
}

type RecordedElement = HTMLElement & { earlyClicks?: Element[] };

/**
 * The buttons to click for the visitor. One per group, the last one: nothing
 * reacted, so a second click on "Filters" or "Price" is impatience, not a
 * wish to undo the first.
 */
function takeEarlyClicks(root: RecordedElement): HTMLElement[] {
  const lastInGroup = new Map<Element | null, HTMLElement>();
  for (const target of root.earlyClicks ?? []) {
    const button = target.closest("button");
    if (button) lastInGroup.set(button.parentElement, button);
  }
  delete root.earlyClicks;
  // A click while React is starting makes it finish at once and then handles
  // that click itself. What came before it in the same group is outdated.
  const current = window.event?.target;
  if (current instanceof Element) {
    lastInGroup.delete(current.closest("button")?.parentElement ?? null);
  }
  return Array.from(lastInGroup.values());
}

/** Call it from a layout effect that runs once, with the element watched. */
export function replayEarlyClicks(root: HTMLElement | null) {
  if (!root) return;
  // One task each, so that every handler sees the state the last one left.
  const buttons = takeEarlyClicks(root);
  const clickNext = () => {
    buttons.shift()?.click();
    if (buttons.length > 0) setTimeout(clickNext);
  };
  if (buttons.length > 0) setTimeout(clickNext);
}
