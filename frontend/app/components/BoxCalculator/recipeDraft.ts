import { isIdempotencyKey } from "../../lib/boxRecipes";
import { isCurrency } from "../../lib/currency";
import { QUANTITY_MAX } from "../../lib/validation";
import {
  isUnconfirmed,
  isUnsaved,
  withSaved,
  type RecipeForm,
  type SavedVersion,
  type TypedAmount,
} from "./recipeForm";
import { DRAFT_PREFIX } from "./keptRecipes";
import type { PackEntry } from "./types";

/**
 * A recipe that is being worked on, kept in this browser while it has unsaved
 * changes. Signing up needs an email link that opens in a new tab, and signing
 * in leaves the page, so it cannot live in the page or in sessionStorage.
 *
 * Each has an entry of its own. A recipe is therefore never overwritten by
 * another one: not from another tab, not by a shared link, and not by what is
 * typed before the page has found out what was kept.
 */
export interface RecipeDraft {
  /** Names the entry. Empty: nothing was typed yet. */
  id: string;
  form: RecipeForm;
  /** The account it was made in; null when nobody was signed in. */
  ownerId: string | null;
  /** The shared link that shows it, because it started there. null: the visitor's own. */
  sharedCode: string | null;
  /** Kept because the visitor went to sign in, and not because they changed it. */
  unchanged?: boolean;
}

/**
 * A shared recipe as it was when the visitor went to sign in. At its own link
 * the shared recipe itself goes first: its owner can have changed it since.
 * One that was sent to be saved is the visitor's, and has a key to keep.
 */
export const isCopy = ({ unchanged, form }: RecipeDraft): boolean =>
  unchanged === true && !isUnconfirmed(form);

export { DRAFT_PREFIX };
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** With one more, the oldest goes. */
export const DRAFTS_MAX = 10;
/** In sessionStorage, for each address: the entry this tab wrote last there. */
const tabKey = (address: string | null) => `pokefin.boxDraft.tab.${address ?? ""}`;

type StoredDraft = RecipeDraft & { savedAt: number };

/** `address`: the shared link, or null for the plain page, where the visitor works on it. */
export function writeDraft(draft: RecipeDraft, address = draft.sharedCode): void {
  store(draft);
  try {
    window.sessionStorage.setItem(tabKey(address), draft.id);
  } catch {
    // Then the newest is first.
  }
}

function store({ id, form, ownerId, sharedCode, unchanged }: RecipeDraft): void {
  try {
    const isNew = window.localStorage.getItem(DRAFT_PREFIX + id) === null;
    window.localStorage.setItem(
      DRAFT_PREFIX + id,
      JSON.stringify({ form, ownerId, sharedCode, unchanged, savedAt: Date.now() })
    );
    if (!isNew) return;
    const others = readAll().filter((draft) => draft.id !== id);
    for (const old of others.slice(DRAFTS_MAX - 1)) clearDraft(old.id);
  } catch {
    // Storage is blocked or full: the recipe lasts until this page closes.
  }
}

export function clearDraft(id: string): void {
  try {
    window.localStorage.removeItem(DRAFT_PREFIX + id);
  } catch {
    // Nothing was kept either.
  }
}

export function readDraft(id: string): RecipeDraft | null {
  return read(id);
}

/** False when the browser stores nothing for this site: a recipe then lasts as long as the page. */
export function canKeepDrafts(): boolean {
  try {
    const key = "pokefin.boxDraftTest";
    window.localStorage.setItem(key, "1");
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * What can be shown at an address, the best first. A shared link has the
 * changes made to that recipe. The plain page has everything: the visitor's own
 * recipes, then the changed shared ones, which would otherwise be lost to a
 * visitor who signs up and comes back without the link.
 */
export function draftsFor(sharedCode: string | null): RecipeDraft[] {
  let tab: string | null = null;
  try {
    tab = window.sessionStorage.getItem(tabKey(sharedCode));
  } catch {
    // Then the newest is first.
  }
  const rank = (draft: RecipeDraft) =>
    draft.id === tab ? 0 : sharedCode === null && draft.sharedCode !== null ? 2 : 1;
  return readAll()
    .filter((draft) => sharedCode === null || draft.sharedCode === sharedCode)
    .sort((a, b) => rank(a) - rank(b));
}

/** Every entry that can be used, the newest first. */
function readAll(): StoredDraft[] {
  let ids: string[];
  try {
    ids = Object.keys(window.localStorage)
      .filter((key) => key.startsWith(DRAFT_PREFIX))
      .map((key) => key.slice(DRAFT_PREFIX.length));
  } catch {
    return [];
  }
  const drafts: StoredDraft[] = [];
  for (const id of ids) {
    const draft = read(id);
    if (draft) drafts.push(draft);
    else clearDraft(id);
  }
  return drafts.sort((a, b) => b.savedAt - a.savedAt);
}

function read(id: string): StoredDraft | null {
  let raw: unknown;
  try {
    raw = JSON.parse(window.localStorage.getItem(DRAFT_PREFIX + id) ?? "null");
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { savedAt, ownerId, sharedCode } = raw;
  if (typeof savedAt !== "number" || Date.now() - savedAt > DRAFT_MAX_AGE_MS) return null;
  if (ownerId !== null && typeof ownerId !== "string") return null;
  if (sharedCode !== null && typeof sharedCode !== "string") return null;
  const form = readForm(raw.form);
  return form && { id, form, ownerId, sharedCode, unchanged: raw.unchanged === true, savedAt };
}

// ---- One page at a time works on a recipe ----

const held = new Map<string, () => void>();
const locks = () => (typeof navigator === "undefined" ? undefined : navigator.locks);

/**
 * Tell the other tabs that this page shows the recipe. Returns the release. A
 * web lock and not an entry in storage: it also ends when the tab crashes or
 * the phone throws it away.
 */
export function holdDraft(id: string): () => void {
  const manager = locks();
  if (!manager || id === "") return () => {};
  // A page can hear that it is back without having been left (CancelledLoadRescue).
  held.get(id)?.();
  const waiting = new AbortController();
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  manager
    .request(DRAFT_PREFIX + id, { signal: waiting.signal }, () => finished)
    .catch(() => {}); // Released before it was granted.
  const release = () => {
    if (held.get(id) === release) held.delete(id);
    waiting.abort();
    finish();
  };
  held.set(id, release);
  return release;
}

/** Calls back with the recipes that other tabs show; at once when the browser cannot tell. */
export function draftsInOtherTabs(callback: (ids: ReadonlySet<string>) => void): void {
  const manager = locks();
  if (!manager) return callback(new Set());
  // The list names the page behind each lock, and this page finds its own name
  // by one more lock. What it holds is no guide: a recipe that it let go before
  // the lock was granted is listed a moment longer, as if another tab had it.
  const own = `pokefin.page.${crypto.randomUUID()}`;
  void manager
    .request(own, async () => {
      const { held: all = [] } = await manager.query();
      const page = all.find(({ name }) => name === own)?.clientId;
      return new Set(
        all.flatMap(({ name, clientId }) =>
          clientId !== page && name?.startsWith(DRAFT_PREFIX)
            ? [name.slice(DRAFT_PREFIX.length)]
            : []
        )
      );
    })
    .catch(() => new Set<string>())
    .then(callback);
}

// ---- A save that succeeded ----

export type SettledSave = { draftId: string; saved: SavedVersion };
const listeners = new Set<(save: SettledSave) => void>();

/**
 * The answer can arrive after the visitor has left the page, or has left it
 * and come back. So it goes to what is kept, and to whatever page shows it.
 */
export function settleSave(save: SettledSave): void {
  const draft = read(save.draftId);
  if (draft) {
    const form = withSaved(draft.form, save.saved);
    // The visitor's own now: the link stands for the shared recipe again.
    if (isUnsaved(form)) store({ ...draft, form, sharedCode: null });
    else clearDraft(draft.id);
  }
  for (const listener of listeners) listener(save);
}

export function onSaveSettled(listener: (save: SettledSave) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// ---- Reading what an older version of the site, or an extension, may have written ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWholeNumber = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;

function readForm(raw: unknown): RecipeForm | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.baseline !== "string") {
    return null;
  }
  const promo = readAmount(raw.promo);
  const retail = readAmount(raw.retail);
  const packs = readPacks(raw.packs);
  if (!promo || !retail || !packs) return null;
  return {
    name: raw.name,
    packs,
    promo,
    retail,
    amountsCurrency: isCurrency(raw.amountsCurrency) ? raw.amountsCurrency : null,
    id: isWholeNumber(raw.id) ? raw.id : undefined,
    shareCode: typeof raw.shareCode === "string" ? raw.shareCode : null,
    saveKey: isIdempotencyKey(raw.saveKey) ? raw.saveKey : undefined,
    baseline: raw.baseline,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    sent: Array.isArray(raw.sent)
      ? raw.sent.filter((content) => typeof content === "string")
      : undefined,
  };
}

function readAmount(raw: unknown): TypedAmount | null {
  if (!isRecord(raw) || typeof raw.text !== "string" || !isCurrency(raw.currency)) return null;
  return { text: raw.text, currency: raw.currency };
}

function readPacks(raw: unknown): PackEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const packs: PackEntry[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !isWholeNumber(item.setId) ||
      !isWholeNumber(item.quantity, QUANTITY_MAX)
    ) {
      return null;
    }
    packs.push({ id: item.id, setId: item.setId, quantity: item.quantity });
  }
  return packs;
}
