import type { Currency } from "../../lib/currency";
import { formatDateOnly, formatMoney } from "../../lib/format";

/** What the line shows, for a visitor who cannot see it. */
export function describeValues(
  days: ReadonlyArray<{ date: string }>,
  shown: ReadonlyArray<number | null>,
  currency: Currency
): string {
  const priced = days.flatMap(({ date }, i) => {
    const value = shown[i];
    return value === null ? [] : [{ date, value }];
  });
  const text = ({ date, value }: { date: string; value: number }) =>
    `${formatMoney(value, currency)} on ${formatDateOnly(date)}`;
  const first = priced[0];
  if (!first) return "";
  if (priced.length === 1) return `${text(first)}.`;
  const sorted = [...priced].sort((a, b) => a.value - b.value);
  return `From ${text(first)} to ${text(priced[priced.length - 1])}. Lowest ${text(sorted[0])}, highest ${text(sorted[sorted.length - 1])}. The left and right arrow keys go from day to day.`;
}
