/**
 * Null-sinking comparators for sortable tables (the Market View table and
 * components/SortableTable, used by /compare).
 *
 * Kept in a plain module (no JSX, no Recharts) so the null-handling rules can
 * be unit tested without rendering a table. Moved from
 * components/MarketView/sorting.ts, which re-exports it.
 */

export type SortDirection = "asc" | "desc";

/** A cell value the table can sort on. `null` means "no data" (rendered "--"). */
export type SortValue = number | string | null;

/**
 * `null` and `NaN` both render as "--", so both must sort as "missing".
 */
export function isMissingSortValue(value: SortValue): boolean {
  return value === null || (typeof value === "number" && Number.isNaN(value));
}

/** Orders two strings. The default is plain `localeCompare`. */
export type StringComparator = (a: string, b: string) => number;

const defaultCompareStrings: StringComparator = (a, b) => a.localeCompare(b);

/**
 * Compares two present (non-missing) values. Strings compare with
 * `compareStrings`, numbers numerically. Always ascending: direction is
 * applied by `compareSortValues`.
 */
function comparePresentValues(
  valueA: number | string,
  valueB: number | string,
  compareStrings: StringComparator
): number {
  if (typeof valueA === "string" || typeof valueB === "string") {
    return compareStrings(String(valueA), String(valueB));
  }
  return valueA - valueB;
}

/**
 * Direction-aware comparator that always sinks missing values to the bottom.
 *
 * The missing-vs-present decision is resolved BEFORE the ascending/descending
 * flip is applied. Resolving it afterwards (the old behaviour) inverted the
 * sink for descending sorts, so every descending column led with a block of
 * "--" rows, which is what "Vol (30d)", "Vol Δ" and "1Y" all did.
 */
export function compareSortValues(
  valueA: SortValue,
  valueB: SortValue,
  direction: SortDirection,
  compareStrings: StringComparator = defaultCompareStrings
): number {
  const missingA = isMissingSortValue(valueA);
  const missingB = isMissingSortValue(valueB);

  if (missingA && missingB) return 0;
  if (missingA) return 1;
  if (missingB) return -1;

  const base = comparePresentValues(
    valueA as number | string,
    valueB as number | string,
    compareStrings
  );
  return direction === "asc" ? base : -base;
}
