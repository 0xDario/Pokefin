// Stands in for the browser's own translation of a page, which cannot run
// offline. Chrome and Edge take every text node out of the page and put
// <font><font>text</font></font> in its place, again after every change.
// Nothing tells React, whose text nodes are then no longer on the page: what it
// writes to them is never seen, and removing one throws. The words stay the
// same here, so a test finds everything by the names it knows.

function translator(early) {
  // The text nodes that were taken out, and where they were.
  const takenOut = new WeakMap();
  // What React did with one of them. Must stay empty.
  window.lostTexts = [];

  const isLeftAlone = (el) =>
    el.closest("font, script, style, noscript, textarea") !== null ||
    el.closest("[translate]")?.getAttribute("translate") === "no";
  function translate() {
    const texts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (text.data.trim() !== "" && !isLeftAlone(text.parentElement)) texts.push(text);
    }
    for (const text of texts) {
      const [outer, inner] = [document.createElement("font"), document.createElement("font")];
      outer.style.cssText = inner.style.cssText = "vertical-align: inherit;";
      inner.textContent = text.data;
      outer.append(inner);
      takenOut.set(text, text.parentElement);
      text.replaceWith(outer);
    }
  }

  const report = (what, text) => {
    const place = takenOut.get(text)?.outerHTML.replace(/<\/?font[^>]*>/g, "").slice(0, 300);
    if (place) window.lostTexts.push(`${what} "${text.data}" in ${place}`);
  };
  window.startTranslation = () => {
    for (const method of ["removeChild", "insertBefore"]) {
      const original = Node.prototype[method];
      Node.prototype[method] = function (...args) {
        // The child to remove, or the one to insert before.
        if (args.at(-1)) report(method, args.at(-1));
        return original.apply(this, args);
      };
    }
    const nodeValue = Object.getOwnPropertyDescriptor(Node.prototype, "nodeValue");
    Object.defineProperty(Node.prototype, "nodeValue", {
      ...nodeValue,
      set(value) {
        report(`wrote "${value}" to`, this);
        nodeValue.set.call(this, value);
      },
    });
    translate();
    // React can replace the whole body, when it finds a page that was translated before it started.
    new MutationObserver(translate).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  };
  if (early) document.addEventListener("DOMContentLoaded", window.startTranslation);
}

/** Before the first goto(). `early` translates every page as soon as it is there, before React has started. */
export const installTranslator = (page, { early = false } = {}) => page.addInitScript(translator, early);

/** Translates the open page, and whatever changes on it, until the next full load. */
export const translate = (page) => page.evaluate(() => window.startTranslation());

/** The texts that React changed or removed in vain, because the translation had replaced them. */
export const lostTexts = (page) => page.evaluate(() => window.lostTexts);
