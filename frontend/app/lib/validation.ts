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
export const PASSWORD_HINT = `At least ${PASSWORD_MIN_LENGTH} characters, with a lowercase letter, an uppercase letter, a number, and a symbol`;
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
  return trimmed.slice(0, NOTES_MAX_LEN);
}

/**
 * ISO date string YYYY-MM-DD that is not in the future.
 */
export function isValidPastDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const todayUtc = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  return d.getTime() <= todayUtc.getTime();
}

/**
 * Strip ASCII control characters (0x00-0x1F, 0x7F) which are never
 * valid in user-supplied tokens we then route on.
 */
export function stripControlChars(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x1F\x7F]/g, "");
}
