import { useSyncExternalStore } from "react";

/**
 * For pages that are prerendered without filters and take them from the URL
 * once React runs (/prices and /market).
 */

const subscribeToNothing = () => () => {};

/** False on the server and during hydration, true from the next render on. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
}

/**
 * The text of an inline script that hides the element it is in when the URL
 * has filters, since the prerendered results are for none. It runs while the
 * browser reads the HTML, before anything after it is painted. See
 * [data-url-pending] in globals.css.
 */
export function hideUnfilteredResults(urlKeys: readonly string[]): string {
  return `if(${JSON.stringify(urlKeys)}.some(function(k){return this.has(k)},new URLSearchParams(location.search)))document.currentScript.parentElement.setAttribute("data-url-pending","")`;
}

/**
 * What the visitor put into the controls marked with data-url-key before React
 * was running, where it differs from `rendered`. Hydration leaves those values
 * alone, but the next render would reset them.
 */
export function readEnteredValues<Key extends string>(
  root: HTMLElement,
  rendered: Readonly<Record<Key, string>>
): Partial<Record<Key, string>> {
  const entered: Partial<Record<Key, string>> = {};
  root
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-url-key]")
    .forEach((control) => {
      const key = control.dataset.urlKey as Key;
      if (control.value !== rendered[key]) entered[key] = control.value;
    });
  return entered;
}
