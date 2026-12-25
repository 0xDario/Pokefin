/**
 * The colour of a gain, a loss or a return, by what is printed: one that
 * rounds to zero is neither, and an unknown one ("--") is grey.
 */
export function gainColor(value: number | null): string {
  if (value === null) return "text-slate-500";
  const printed = Number(value.toFixed(2));
  if (printed === 0) return "text-slate-900";
  return printed > 0 ? "text-[var(--pf-gain-text)]" : "text-[var(--pf-loss-text)]";
}
