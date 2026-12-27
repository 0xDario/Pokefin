"use client";

/**
 * Keeps a page alive that the browser has translated (React issue 11538).
 *
 * Chrome's translation takes React's text nodes out of the page and puts
 * <font> elements in their place. When React later removes such a text, or
 * inserts something in front of it, the browser throws, and the whole page is
 * replaced by the error page. With this, such a call does what is still
 * possible. A call that would not have thrown is passed on as it is.
 *
 * It is only the net. It cannot know which <font> stands for the text, so what
 * React wanted to change or remove stays on the page with its old words. The
 * rule stays: a text that can change or disappear is one string in an element
 * of its own (<span>{`${n} holdings`}</span>, not {n} holding{s}). React then
 * replaces what is in the element, or removes the element. The tests in
 * e2e/translated.test.mjs fail for a text that breaks the rule.
 */
export function installTranslationGuard(): void {
  const { removeChild, insertBefore } = Node.prototype;

  Node.prototype.removeChild = function <T extends Node>(child: T): T {
    if (!(child instanceof Node) || child.parentNode === this) return removeChild.call(this, child) as T;
    // Moved into another element, it has to go from there. Otherwise it is gone already.
    if (this.contains(child)) removeChild.call(child.parentNode!, child);
    return child;
  };

  Node.prototype.insertBefore = function <T extends Node>(node: T, next: Node | null): T {
    let place = next;
    // Before the element that it was moved into, or at the end when it is gone.
    while (place instanceof Node && place.parentNode !== this) place = place.parentNode;
    return insertBefore.call(this, node, place) as T;
  };
}

// While this module loads, so before React touches the page.
if (typeof window !== "undefined") installTranslationGuard();

/** Renders nothing. In the layout, so that every page loads this module. */
export default function TranslationGuard() {
  return null;
}
