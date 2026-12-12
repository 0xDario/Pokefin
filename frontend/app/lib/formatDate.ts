/**
 * Display formatting for calendar dates.
 *
 * A date-only value (sets.release_date, or the leading YYYY-MM-DD of a
 * recorded_at) names a day, not an instant: it is the same day for every
 * visitor. Both the time zone and the locale are pinned here, because a bare
 * toLocaleDateString() resolves each of them from wherever it happens to run:
 *
 *  - Zone. The day is built at UTC midnight, so it has to be read back in UTC.
 *    Read in the viewer's zone it is the evening before for everyone west of
 *    Greenwich, which printed a 2026-09-16 release as 9/15/2026.
 *  - Locale. The server formats with Node's default and the browser with the
 *    visitor's ("2026-09-16" against "9/16/2026").
 *
 * Either difference gives the server and the browser two strings for one
 * value, which fails hydration (React error #418) and leaves the visitor with
 * whichever string the browser computed.
 */

// A leading YYYY-MM-DD, alone or followed by a time ("T" or a space).
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/;

// Month as a word, so the pinned format is not misread where day comes first.
const DATE_ONLY_FORMAT = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/**
 * "Sep 16, 2026" for "2026-09-16" (or for a timestamp starting with it), the
 * same on the server and in every browser. "Unknown" when there is no leading
 * date to read.
 */
export function formatDateOnly(value: string | null | undefined): string {
  const match = value ? DATE_KEY_PATTERN.exec(value) : null;
  if (!match) return "Unknown";
  const [, year, month, day] = match;
  return DATE_ONLY_FORMAT.format(
    Date.UTC(Number(year), Number(month) - 1, Number(day))
  );
}
