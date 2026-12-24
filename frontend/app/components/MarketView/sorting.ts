/**
 * Market View column defaults. The null-sinking comparator is shared with
 * components/SortableTable and lives in lib/sorting.ts; it is re-exported
 * here so existing imports keep working.
 */
import type { SortDirection } from "../../lib/sorting";

export {
  compareSortValues,
  isMissingSortValue,
  type SortDirection,
  type SortValue,
  type StringComparator,
} from "../../lib/sorting";

/**
 * Default direction for a freshly clicked column header. Columns where a
 * *smaller* number is the "better"/more interesting value open ascending.
 */
export function getDefaultSortDirection(key: string): SortDirection {
  if (key === "product" || key === "set") return "asc";
  if (key === "days_since_release") return "asc";
  if (key === "max_drawdown" || key === "volatility_30d") return "asc";
  return "desc";
}
