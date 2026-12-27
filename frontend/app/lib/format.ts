/**
 * Every user-visible date, timestamp and money string on the site.
 *
 * The rule: output must not depend on the runtime's locale or time zone. The
 * same component renders on Vercel (en-US, UTC) and then hydrates in each
 * visitor's browser; any difference is a React hydration error, and formatting
 * a UTC date key in the viewer's zone printed release dates one day early west
 * of Greenwich (F007). So:
 *
 * - Date-only values (YYYY-MM-DD keys such as sets.release_date) are formatted
 *   by string split and a fixed month table. No Date, no Intl, no zone.
 * - Instants (recorded_at, last_updated) are shown in DISPLAY_TIME_ZONE, the
 *   day as well as the time (formatRecordedDate, not formatDateOnly), with its
 *   abbreviation next to a time, assembled from formatToParts so ICU punctuation changes
 *   between Node and browser versions cannot leak into the text.
 *   formatLocalTimestamp is the exception, for what only the browser draws.
 * - Money is always labelled (US$ for USD, C$ for CAD, never a bare $) and en-US digit
 *   grouping.
 *
 * Every Intl object here is built once at module scope (F072). Do not build
 * formatters inside components or per call.
 */

export type CurrencyCode = "USD" | "CAD";

export const CURRENCY_SYMBOL: Readonly<Record<CurrencyCode, string>> = {
  USD: "US$",
  CAD: "C$",
};

/**
 * The zone every timestamp is shown in. Fixed, not the viewer's, so that the
 * server render and every browser print the same string; the abbreviation
 * (EDT/EST) is always shown next to it.
 */
export const DISPLAY_TIME_ZONE = "America/Toronto";

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

// A leading YYYY-MM-DD. Accepts "2026-09-26", "2026-09-26T04:12:00" and
// "2026-09-26 04:12:00"; the date part of a recorded_at is its UTC date.
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/;

function splitDateKey(value: string): [number, number, number] | null {
  const match = DATE_KEY_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return [year, month, day];
}

/** "2026-09-26" -> "Sep 26, 2026". Fallback for empty or malformed input. */
export function formatDateOnly(
  value: string | null | undefined,
  fallback = "Unknown"
): string {
  if (!value) return fallback;
  const parts = splitDateKey(value);
  if (!parts) return fallback;
  const [year, month, day] = parts;
  return `${MONTHS_SHORT[month - 1]} ${day}, ${year}`;
}

/** "2026-09-26" -> "Sep 26". For chart axes and tooltips. */
export function formatMonthDay(
  value: string | null | undefined,
  fallback = ""
): string {
  if (!value) return fallback;
  const parts = splitDateKey(value);
  if (!parts) return fallback;
  const [, month, day] = parts;
  return `${MONTHS_SHORT[month - 1]} ${day}`;
}

/** "2026-09-26" -> "Sep 2026". For the axis of a narrow chart. */
export function formatMonthYear(value: string): string {
  const [year, month] = splitDateKey(value) ?? [];
  return year && month ? `${MONTHS_SHORT[month - 1]} ${year}` : "";
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const OFFSET_RE = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const HOUR_ONLY_OFFSET_RE = /([+-]\d{2})$/;
const EXTRA_FRACTION_RE = /(\.\d{3})\d+/;

/**
 * Parse a recorded_at / last_updated value as the UTC instant it is.
 *
 * Those columns are `timestamp without time zone` holding UTC, so PostgREST
 * returns them with no offset ("2026-09-25T04:12:00.123456"). new Date() reads
 * an offset-less date-time as LOCAL time, shifting it by the runtime's UTC
 * offset (F122). This appends Z when there is no offset, accepts a space
 * separator and date-only values, keeps explicit offsets, and trims
 * microseconds. Returns an Invalid Date (getTime() is NaN) for garbage, like
 * new Date() does, so it is a drop-in replacement.
 */
export function parseRecordedAt(raw: string | null | undefined): Date {
  if (!raw) return new Date(Number.NaN);
  const value = raw.trim().replace(" ", "T");
  if (DATE_ONLY_RE.test(value)) return new Date(`${value}T00:00:00Z`);
  const tIndex = value.indexOf("T");
  if (tIndex === -1) return new Date(Number.NaN);
  const normalised = value.replace(EXTRA_FRACTION_RE, "$1");
  // Only look for an offset after the "T": the date part's "-26" is not one.
  const timePart = normalised.slice(tIndex + 1);
  if (OFFSET_RE.test(timePart)) {
    // V8 rejects a bare "+00"; psql-style output uses it.
    return new Date(normalised.replace(HOUR_ONLY_OFFSET_RE, "$1:00"));
  }
  return new Date(`${normalised}Z`);
}

/** The UTC calendar date (YYYY-MM-DD) of a recorded_at, or null if unparseable. */
export function recordedAtDateKey(raw: string | null | undefined): string | null {
  const date = parseRecordedAt(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

// Numeric parts only (plus the zone abbreviation). hourCycle h23 so AM/PM is
// computed here rather than taken from ICU's dayPeriod text.
const TIMESTAMP_OPTIONS = {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hourCycle: "h23",
  timeZoneName: "short",
} as const;
const TIMESTAMP_PARTS = new Intl.DateTimeFormat("en-US", {
  ...TIMESTAMP_OPTIONS,
  timeZone: DISPLAY_TIME_ZONE,
});
const LOCAL_TIMESTAMP_PARTS = new Intl.DateTimeFormat("en-US", TIMESTAMP_OPTIONS);

export interface FormatTimestampOptions {
  /** Default true. False drops the year: "Sep 25, 12:12 AM EDT". */
  withYear?: boolean;
  /** Returned for null, "" or an unparseable value. Default "Unknown". */
  fallback?: string;
}

/** An instant's wall-clock pieces, in DISPLAY_TIME_ZONE by default, or null if unparseable. */
function displayParts(
  value: string | Date | null | undefined,
  format: Intl.DateTimeFormat = TIMESTAMP_PARTS
): { monthDay: string; year: string; time: string } | null {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "string" ? parseRecordedAt(value) : value;
  if (Number.isNaN(date.getTime())) return null;

  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of format.formatToParts(date)) {
    parts[part.type] = part.value;
  }
  // % 24 guards engines that report midnight as "24" despite h23.
  const hour24 = Number(parts.hour) % 24;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const period = hour24 < 12 ? "AM" : "PM";
  return {
    monthDay: `${MONTHS_SHORT[Number(parts.month) - 1]} ${Number(parts.day)}`,
    year: String(parts.year),
    time: `${hour12}:${parts.minute} ${period} ${parts.timeZoneName}`,
  };
}

/**
 * An instant in DISPLAY_TIME_ZONE with its abbreviation:
 * "Sep 25, 2026, 12:12 AM EDT". Strings go through parseRecordedAt.
 */
export function formatTimestamp(
  value: string | Date | null | undefined,
  { withYear = true, fallback = "Unknown" }: FormatTimestampOptions = {}
): string {
  const parts = displayParts(value);
  if (!parts) return fallback;
  const date = withYear ? `${parts.monthDay}, ${parts.year}` : parts.monthDay;
  return `${date}, ${parts.time}`;
}

/**
 * formatTimestamp in the visitor's own time zone. Only for what is never drawn
 * on the server, such as a chart: the server would print another time.
 */
export function formatLocalTimestamp(value: string): string {
  const parts = displayParts(value, LOCAL_TIMESTAMP_PARTS);
  return parts ? `${parts.monthDay}, ${parts.year}, ${parts.time}` : "Unknown";
}

/**
 * The day part of formatTimestamp: "2026-05-08T00:25:54" -> "May 7, 2026".
 * For an instant shown without its time. formatDateOnly would print its UTC
 * day, which is a day ahead of formatTimestamp every evening in Toronto.
 * A value that is only a date has no time to convert and prints as written.
 */
export function formatRecordedDate(
  value: string | Date | null | undefined,
  { withYear = true, fallback = "Unknown" }: FormatTimestampOptions = {}
): string {
  if (typeof value === "string" && DATE_ONLY_RE.test(value.trim())) {
    return withYear ? formatDateOnly(value, fallback) : formatMonthDay(value, fallback);
  }
  const parts = displayParts(value);
  if (!parts) return fallback;
  return withYear ? `${parts.monthDay}, ${parts.year}` : parts.monthDay;
}

/** The time part of formatTimestamp: "12:12 AM EDT". */
export function formatRecordedTime(
  value: string | Date | null | undefined,
  fallback = ""
): string {
  return displayParts(value)?.time ?? fallback;
}

const MONEY_FORMATTERS = {
  0: new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  2: new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
} as const;

export interface FormatMoneyOptions {
  /** Default 2. Use 0 for chart axis ticks. */
  decimals?: 0 | 2;
  /** Prefix "+" on gains. Negative is always "-", and what prints as zero has no sign. */
  signed?: boolean;
  /** Returned for null, undefined, NaN and Infinity. Default "--". */
  missing?: string;
}

/**
 * A value ALREADY in `currency` (this does not convert):
 * formatMoney(1649.99, "CAD") -> "C$1,649.99"; formatMoney(-100) -> "-US$100.00".
 */
export function formatMoney(
  value: number | null | undefined,
  currency: CurrencyCode = "USD",
  { decimals = 2, signed = false, missing = "--" }: FormatMoneyOptions = {}
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return missing;
  const digits = MONEY_FORMATTERS[decimals].format(Math.abs(value));
  // -0.001 must print "US$0.00", not "-US$0.00".
  const roundsToZero = !/[1-9]/.test(digits);
  const negative = value < 0 && !roundsToZero;
  const sign = negative ? "-" : signed && !roundsToZero ? "+" : "";
  return `${sign}${CURRENCY_SYMBOL[currency]}${digits}`;
}

/**
 * The amount formatMoney prints, as a number. Round what a visitor can add up
 * before calculating with it: a gain is the difference of the two amounts next
 * to it. Works on the decimal digits, like Intl: 1.005 is 1.01, where
 * Math.round(1.005 * 100) / 100 gives 1.
 */
export function roundToCents(value: number): number {
  const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
  const amount = Math.round(Number(`${digits}e${Number(exponent) + 2}`)) / 100;
  return value < 0 ? 0 - amount : amount;
}

const INTEGER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 1234 -> "1,234". Counts and limits in copy. */
export function formatInteger(value: number): string {
  return INTEGER_FORMAT.format(value);
}

/**
 * 3.456 -> "+3.46%", -0.001 -> "0.00%". The sign comes from the rounded
 * figure, so nothing prints as "-0.00%".
 */
export function formatSignedPercent(value: number): string {
  const digits = Math.abs(value).toFixed(2);
  if (Number(digits) === 0) return "0.00%";
  return `${value > 0 ? "+" : "-"}${digits}%`;
}
