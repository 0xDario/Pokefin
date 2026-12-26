/**
 * For pages that are prerendered without filters and take them from the URL
 * once React runs (/prices and /market). See also components/EarlyClicks.tsx.
 */

const LATE_AFTER_MS = 5_000;

/**
 * The text of an inline script that hides the element it is in when the URL
 * has filters, since the prerendered results are for none. It runs while the
 * browser reads the HTML, before anything after it is painted. See
 * [data-url-pending] in globals.css.
 *
 * Only React shows the results again, and it never starts when one of the
 * page's scripts got lost on the way. So some seconds after the page has loaded
 * (that waits for slow scripts, and comes after a failed one too), the element
 * offers a reload instead. A lost script alone is no reason: Next asks for some
 * of them again.
 */
export function hideUnfilteredResults(urlKeys: readonly string[]): string {
  return `(function(e,q){if(!${JSON.stringify(urlKeys)}.some(function(k){return q.has(k)}))return;e.setAttribute("data-url-pending","");addEventListener("load",function(){setTimeout(function(){if(e.hasAttribute("data-url-pending"))e.setAttribute("data-url-pending","late")},${LATE_AFTER_MS})})})(document.currentScript.parentElement,new URLSearchParams(location.search))`;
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
