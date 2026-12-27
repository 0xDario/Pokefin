/**
 * The page that the visitor has asked for and does not see yet: Next changes
 * the address only when the answer is there. Told by instrumentation-client.ts,
 * read by FreshFigures.tsx and CancelledLoadRescue.tsx.
 */

/** A page that takes longer does not come any more. */
const GIVE_UP_AFTER_MS = 30_000;
/** A phone's browser hides its bars while the page scrolls, which changes how far down it goes. */
const BROWSER_BARS_PX = 120;

type Asked = {
  address: string;
  opensAtTop: boolean;
  /** Back or Forward. They change the address first, while the page before is still on screen. */
  isBack: boolean;
  /** Where the page before ends, and whether the browser stopped there on the way to the place it knows. */
  end: number;
  isCutOff: boolean;
  askedAt: number;
};
let asked: Asked | null = null;

export function startLeaving(href: string, isBack = false): void {
  if (!isBack) rememberPlace();
  const url = new URL(href, window.location.href);
  const opensAtTop = !isBack && url.href !== window.location.href && url.hash === "";
  const end = document.documentElement.scrollHeight - window.innerHeight - BROWSER_BARS_PX;
  asked = { address: url.href, opensAtTop, isBack, end, isCutOff: false, askedAt: Date.now() };
}
export function endLeaving(): void {
  asked = null;
}
export const isLeaving = (): boolean => asked !== null && Date.now() - asked.askedAt < GIVE_UP_AFTER_MS;
/** The last page that was asked for and is not there yet, however long ago. */
export const askedAddress = (): string | null => asked?.address ?? null;
/** What was asked for, once the page has that address. Also a link to the same page with other filters, or none. */
export const atAskedAddress = (): Asked | null => (asked?.address === window.location.href ? asked : null);

/** By address. Handed to the next document, for Back from a page that loaded itself anew. */
const PLACES_KEY = "pokefin.places";
const places = readPlaces();
function readPlaces(): Map<string, number> {
  try {
    return new Map<string, number>(JSON.parse(window.sessionStorage.getItem(PLACES_KEY) ?? "[]"));
  } catch {
    return new Map();
  }
}
export function keepPlaces(): void {
  try {
    window.sessionStorage.setItem(PLACES_KEY, JSON.stringify([...places]));
  } catch {
    // Without storage the places are known as long as the document lives.
  }
}
export function rememberPlace(): void {
  if (asked?.isBack && isLeaving()) asked.isCutOff ||= window.scrollY >= asked.end;
  else places.set(window.location.href, window.scrollY);
}
/**
 * How far down the page was that Back or Forward has brought, when the browser
 * could not go there. Else 0: it knows better, because the same address can be in
 * the history twice.
 */
export function placeMissed(): number {
  if (!asked?.isBack || !(asked.isCutOff || window.scrollY >= asked.end)) return 0;
  return places.get(asked.address) ?? 0;
}
