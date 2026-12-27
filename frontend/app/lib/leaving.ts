/**
 * The page that the visitor has asked for and does not see yet: Next changes
 * the address only when the answer is there. Told by instrumentation-client.ts,
 * read by FreshFigures.tsx and CancelledLoadRescue.tsx.
 */

/** A page that takes longer does not come any more. */
const GIVE_UP_AFTER_MS = 30_000;

type Asked = { address: string; opensAtTop: boolean; askedAt: number };
let asked: Asked | null = null;

export function startLeaving(href: string): void {
  const url = new URL(href, window.location.href);
  // Back and Forward change the address first, and the browser finds the place.
  const opensAtTop = url.href !== window.location.href && url.hash === "";
  asked = { address: url.href, opensAtTop, askedAt: Date.now() };
}
export function endLeaving(): void {
  asked = null;
}
export const isLeaving = (): boolean => asked !== null && Date.now() - asked.askedAt < GIVE_UP_AFTER_MS;
/** The last page that was asked for and is not there yet, however long ago. */
export const askedAddress = (): string | null => asked?.address ?? null;
/** What was asked for, once the page has that address. Also a link to the same page with other filters, or none. */
export const atAskedAddress = (): Asked | null => (asked?.address === window.location.href ? asked : null);
