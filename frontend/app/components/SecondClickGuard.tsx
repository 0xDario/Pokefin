"use client";

import { useEffect } from "react";
import { useHydrated } from "./EarlyClicks";

/**
 * The second click of a double click belongs to what the first one hit. By
 * then a dialog can have opened there, a button can have slid into the place,
 * or the next row can have moved up. The visitor has not seen that yet, so the
 * click must not delete, share or confirm it. What counts is the picture that
 * the visitor aimed at, the one before the first click: a neighbour that was
 * at that spot is a quick second choice, also when the page has shifted a
 * little since. One guard for the whole site, because every list, dialog and
 * button bar has the same problem.
 */
const QUICK_MS = 500;
// A mouse that has not moved. A finger does not hit the same spot twice.
const SAME_SPOT_PX = { mouse: 6, touch: 30 };
const TOLERANCE_PX = 3;

type Click = {
  control: Element | null;
  at: number;
  x: number;
  y: number;
  /** The controls within reach of a second click, and where they were. */
  around: Map<Element, DOMRect[]>;
};
let last: Click | null = null;

/**
 * What a click operates. A label stands for its field, which gets a click of
 * its own, and a click beside an open dialog hits the <dialog> itself.
 */
const controlOf = (area: Element | null): Element | null =>
  area instanceof HTMLLabelElement ? (area.control ?? area) : area;

function areaOf(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  if (target instanceof HTMLDialogElement) return target;
  return target.closest(
    "a, button, input, select, textarea, summary, label, [role=option], [role=radio], [role=tab], [role=menuitem]"
  );
}

function controlsAround(x: number, y: number, reach: number): Click["around"] {
  const areas = new Set<Element>();
  const steps = [-1, -2 / 3, -1 / 3, 0, 1 / 3, 2 / 3, 1].map((step) => step * reach);
  for (const dx of steps) {
    for (const dy of steps) {
      const area = areaOf(document.elementFromPoint(x + dx, y + dy));
      if (area !== null) areas.add(area);
    }
  }
  const around: Click["around"] = new Map();
  for (const area of areas) {
    const control = controlOf(area)!;
    around.set(control, [...(around.get(control) ?? []), area.getBoundingClientRect()]);
  }
  return around;
}

/** Whether `control` was at this spot at the time of `click`. */
const wasAt = (x: number, y: number, control: Element, { around }: Click): boolean =>
  (around.get(control) ?? []).some(
    (box) =>
      x >= box.x - TOLERANCE_PX && x <= box.x + box.width + TOLERANCE_PX &&
      y >= box.y - TOLERANCE_PX && y <= box.y + box.height + TOLERANCE_PX
  );

export function guardSecondClick(event: MouseEvent): void {
  // The keyboard and click() have no position. They do what they are told.
  if (event.detail === 0) return;
  const reach = SAME_SPOT_PX[(event as PointerEvent).pointerType === "mouse" ? "mouse" : "touch"];
  const [x, y] = [event.clientX, event.clientY];
  const first = last;
  const click = { control: controlOf(areaOf(event.target)), at: event.timeStamp, x, y, around: controlsAround(x, y, reach) };
  last = click;
  if (first === null || click.control === null || click.control === first.control) return;
  if (click.at - first.at > QUICK_MS || Math.hypot(x - first.x, y - first.y) > reach) return;
  if (wasAt(x, y, click.control, first)) return;
  // A third one belongs to it, too. Not longer: somebody who clears a list
  // clicks the same spot again and again.
  last = first;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/**
 * The same for a first click that loaded a new document, such as Search on the
 * home page: nothing on this page was there when the visitor aimed. Inline,
 * because the second click often comes before React does, and the buttons that
 * remember early clicks would press themselves later. Only for a page opened
 * from another one: after a reload or a typed address the click before it has
 * nothing to do with this page.
 */
const GUARD_ACROSS_PAGES = `(function(){if(window.guardsAcrossPages)return;window.guardsAcrossPages=true;var key="lastClick",first=null;try{if(document.referrer&&performance.getEntriesByType("navigation")[0].type==="navigate")first=JSON.parse(sessionStorage.getItem(key))}catch(e){}addEventListener("click",function(e){if(!e.detail)return;var at=performance.timeOrigin+e.timeStamp;if(first&&at-first.at<=${QUICK_MS}&&Math.hypot(e.clientX-first.x,e.clientY-first.y)<=(e.pointerType==="mouse"?${SAME_SPOT_PX.mouse}:${SAME_SPOT_PX.touch})){e.preventDefault();e.stopImmediatePropagation();return}try{sessionStorage.setItem(key,JSON.stringify({at:at,x:e.clientX,y:e.clientY}))}catch(e){}},true)})()`;

/** Put it first in the body. */
export default function SecondClickGuard() {
  const hydrated = useHydrated();
  useEffect(() => {
    // A page that React draws from nothing, like that of a product that does
    // not exist, has not run the script in its HTML. Elsewhere it does nothing.
    const script = document.createElement("script");
    script.textContent = GUARD_ACROSS_PAGES;
    document.head.append(script);
    script.remove();
    // On window and before React, which listens further in.
    window.addEventListener("click", guardSecondClick, true);
    return () => window.removeEventListener("click", guardSecondClick, true);
  }, []);
  return hydrated ? null : <script dangerouslySetInnerHTML={{ __html: GUARD_ACROSS_PAGES }} />;
}
