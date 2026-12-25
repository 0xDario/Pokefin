/**
 * Shared numeric / string validation helpers.
 *
 * These bounds intentionally mirror the DB CHECK constraints in
 * migrations/0003_integrity_constraints.sql and
 * migrations/0008_box_recipes_rls_hardening.sql so the client and DB
 * agree, but the DB stays the authority.
 */

export const QUANTITY_MIN = 1;
export const QUANTITY_MAX = 100_000;
export const PRICE_MIN = 0;
export const PRICE_MAX = 1_000_000;
export const NOTES_MAX_LEN = 1_000;
export const RECIPE_NAME_MAX_LEN = 200;
export const RECIPE_PACKS_MAX = 50;

/**
 * Password rule. Mirrors Supabase Auth > Password Security: "Minimum
 * password length" and "Password requirements" (audits/HARDENING_FOLLOWUPS.md
 * section 2). Supabase stays the authority; this copy lets the forms and
 * the /api/auth/* routes name the exact problem before a round trip,
 * which also saves the single-use captcha token.
 */
export const PASSWORD_MIN_LENGTH = 12;
/** bcrypt reads no more than this. Bytes, not characters: "é" takes 2 and an emoji 4. */
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_HINT = `${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_BYTES} characters, with a lowercase letter, an uppercase letter, a number, and a symbol`;
export const PASSWORD_TOO_LONG_MESSAGE = `Password is too long. Use at most ${PASSWORD_MAX_BYTES} characters. Accented letters and emoji count as 2 to 4.`;
export const PASSWORD_TOO_SHORT_MESSAGE = `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`;
export const PASSWORD_WEAK_MESSAGE = `Password must be at least ${PASSWORD_MIN_LENGTH} characters and include a lowercase letter, an uppercase letter, a number, and a symbol.`;

const PASSWORD_CLASSES: RegExp[] = [
  /[a-z]/,
  /[A-Z]/,
  /[0-9]/,
  // Exactly Supabase's symbol set. A space or an accented letter does not count.
  /[!@#$%^&*()_+\-=[\]{};':"\\|<>?,./`~]/,
];

/** The message for the first password rule broken, or null when it passes. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return PASSWORD_TOO_SHORT_MESSAGE;
  if (new Blob([password]).size > PASSWORD_MAX_BYTES) return PASSWORD_TOO_LONG_MESSAGE;
  if (!PASSWORD_CLASSES.every((re) => re.test(password))) return PASSWORD_WEAK_MESSAGE;
  return null;
}

/**
 * Username rule. Mirrors CHECK profiles_username_format in
 * migrations/0003_integrity_constraints.sql:66-68. Keep all three in sync.
 */
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;
export const USERNAME_RE = /^[A-Za-z0-9_]{3,32}$/;
export const USERNAME_HINT = "3 to 32 characters: letters, numbers, and underscores";
export const USERNAME_FORMAT_MESSAGE =
  "Username must be 3 to 32 characters and use only letters, numbers, and underscores.";

export function isValidUsername(s: unknown): s is string {
  return typeof s === "string" && USERNAME_RE.test(s);
}

export function isFiniteInRange(
  n: unknown,
  min: number,
  max: number
): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
}

export function isValidQuantity(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isInteger(n) &&
    n >= QUANTITY_MIN &&
    n <= QUANTITY_MAX
  );
}

export function isValidPrice(n: unknown): n is number {
  return isFiniteInRange(n, PRICE_MIN, PRICE_MAX);
}

export function clampNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const trimmed = notes.trim();
  if (!trimmed) return null;
  // Half an emoji, as the cut can leave behind, or a NUL makes Postgres refuse the whole row.
  return trimmed.slice(0, NOTES_MAX_LEN).replace(/\p{Surrogate}|\0/gu, "") || null;
}

/**
 * YYYY-MM-DD for `now` in `timeZone`. With no timeZone this is the runtime's
 * own zone: the viewer's zone in a browser, UTC on Vercel. Intl is used rather
 * than getFullYear/getMonth/getDate so tests can pass a zone explicitly.
 */
export function localDateKey(now: Date = new Date(), timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: "year" | "month" | "day") =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** YYYY-MM-DD of `now` in UTC: the day Postgres calls current_date. */
export function utcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * The latest purchase date the UI offers and pre-fills.
 *
 * The earlier of the viewer's local day and the UTC day. Not the local day
 * alone: east of UTC in the morning the local day is ahead of UTC, and the DB
 * CHECK portfolio_holdings_date_not_future (migration 0003) compares against
 * current_date in UTC, so the insert would fail with a raw constraint error.
 * Not the UTC day alone: west of UTC in the evening that is tomorrow, which is
 * what F060 reported. Server-side validation stays UTC (isValidPastDate with
 * no second argument) and is never loosened.
 */
export function maxPurchaseDateKey(now: Date = new Date(), timeZone?: string): string {
  const local = localDateKey(now, timeZone);
  const utc = utcDateKey(now);
  return local < utc ? local : utc;
}

/**
 * The Pokémon Trading Card Game first came out in 1996. An earlier purchase
 * date is a typing mistake: a date field reads "26" as the year 26.
 */
export const EARLIEST_PURCHASE_DATE = "1996-01-01";

/**
 * ISO date string YYYY-MM-DD that is a real calendar date, not before
 * EARLIEST_PURCHASE_DATE and not after `maxDateKey` (default: today in UTC,
 * matching the DB CHECK).
 */
export function isValidPastDate(s: unknown, maxDateKey?: string): s is string {
  if (typeof s !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  // Date rolls 2026-02-31 over to 2026-03-03; Postgres rejects it. Round-trip
  // so an impossible date is reported here, not as a raw 22008 later.
  if (d.toISOString().slice(0, 10) !== s) return false;
  return s >= EARLIEST_PURCHASE_DATE && s <= (maxDateKey ?? utcDateKey());
}

/**
 * Strip ASCII control characters (0x00-0x1F, 0x7F) which are never
 * valid in user-supplied tokens we then route on.
 */
export function stripControlChars(s: string): string {
  return s.replace(/[\x00-\x1F\x7F]/g, "");
}
