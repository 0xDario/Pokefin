"use client";

import { useEffect } from "react";

/**
 * The second click of a double click belongs to what the first one hit. By
 * then a dialog can have opened there, a button can have slid into the place,
 * or the next row can have moved up. The visitor has not seen that yet, so the
 * click must not delete, share or confirm it. One guard for the whole site,
 * because every list, dialog and button bar has the same problem.
 */
const QUICK_MS = 500;
// A mouse that has not moved. A finger does not hit the same spot twice.
const SAME_SPOT_PX = { mouse: 6, touch: 30 };

type Click = { control: Element | null; at: number; x: number; y: number };
let last: Click | null = null;

/**
 * What a click operates. A label stands for its field, which gets a click of
 * its own, and a click beside an open dialog hits the <dialog> itself.
 */
function controlOf(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  if (target instanceof HTMLDialogElement) return target;
  const control = target.closest(
    "a, button, input, select, textarea, summary, label, [role=option], [role=radio], [role=tab], [role=menuitem]"
  );
  return control instanceof HTMLLabelElement ? (control.control ?? control) : control;
}

export function guardSecondClick(event: MouseEvent): void {
  // The keyboard and click() have no position. They do what they are told.
  if (event.detail === 0) return;
  const first = last;
  const click = { control: controlOf(event.target), at: event.timeStamp, x: event.clientX, y: event.clientY };
  last = click;
  if (first === null || click.control === null || click.control === first.control) return;
  const spot = SAME_SPOT_PX[(event as PointerEvent).pointerType === "mouse" ? "mouse" : "touch"];
  if (click.at - first.at > QUICK_MS || Math.hypot(click.x - first.x, click.y - first.y) > spot) return;
  // A third one belongs to it, too. Not longer: somebody who clears a list
  // clicks the same spot again and again.
  last = first;
  event.preventDefault();
  event.stopImmediatePropagation();
}

export default function SecondClickGuard() {
  useEffect(() => {
    // On window and before React, which listens further in.
    window.addEventListener("click", guardSecondClick, true);
    return () => window.removeEventListener("click", guardSecondClick, true);
  }, []);
  return null;
}
