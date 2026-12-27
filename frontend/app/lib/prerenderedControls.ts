/**
 * For pages that are prerendered without filters and take them from the URL
 * once React runs (/prices and /market). See also components/EarlyClicks.tsx.
 */

const LATE_AFTER_LOAD_MS = 5_000;
/** "load" does not come while a script is still awaited, on a connection that went dead. */
const LATE_AT_LAST_MS = 20_000;

/**
 * A press on the offer gets the page's scripts anew before it reloads: Safari's
 * engine goes on with a lost one, without asking for it again, when the page
 * names it in advance (<link rel="preload">). A plain link when that is not possible.
 * On the window and in the capture phase, because React can be running with only
 * this part of the page missing, and then keeps the click from getting here.
 * The new page starts where the visitor was before the offer came.
 */
const RELOAD_WITH_SCRIPTS = `function(event){if(!event.target.closest("[data-url-late] a[href='']"))return;var limit=AbortSignal.timeout(10000);Promise.all(Array.from(document.querySelectorAll('script[src^="/_next/"]:not([nomodule]),link[rel="preload"][as="script"]'),function(s){return fetch(s.src||s.href,{cache:"reload",signal:limit}).then(function(r){return r.blob()}).catch(function(){})})).then(function(){location.reload()});event.preventDefault();e.setAttribute("data-url-pending","");scrollTo(0,y)}`;

/**
 * The text of an inline script that hides the element it is in when the URL
 * has filters, since the prerendered results are for none. It runs while the
 * browser reads the HTML, before anything after it is painted. See
 * [data-url-pending] in globals.css.
 *
 * Only React shows the results again, and it never starts when one of the
 * page's scripts got lost on the way. So some seconds after the page has loaded
 * (that waits for slow scripts, and comes after a failed one too), or when even
 * that takes too long, the element offers a reload instead. A lost script alone
 * is no reason: Next asks for some of them again. React may still come after the
 * offer, and takes it away. The offer makes the page short again, so it is
 * brought into view for somebody who was further down.
 */
export function hideUnfilteredResults(urlKeys: readonly string[]): string {
  return `(function(e,q,y){if(!${JSON.stringify(urlKeys)}.some(function(k){return q.has(k)}))return;e.setAttribute("data-url-pending","");function late(){if(e.getAttribute("data-url-pending")!=="")return;y=scrollY;e.setAttribute("data-url-pending","late");if(e.getBoundingClientRect().top<0)e.scrollIntoView()}addEventListener("click",${RELOAD_WITH_SCRIPTS},true);setTimeout(late,${LATE_AT_LAST_MS});addEventListener("load",function(){setTimeout(late,${LATE_AFTER_LOAD_MS})})})(document.currentScript.parentElement,new URLSearchParams(location.search),0)`;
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
