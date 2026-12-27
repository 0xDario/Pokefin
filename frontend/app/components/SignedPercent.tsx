import { formatSignedPercent } from "../lib/format";

/**
 * A percentage that is a gain or a loss: signed, green or red, neutral at
 * 0.00%, "--" when it is missing. Not for sizes such as volatility.
 */
export default function SignedPercent({
  value,
  className = "font-semibold",
}: {
  value: number | null | undefined;
  className?: string;
}) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return <span className="text-slate-500">--</span>;
  }
  const text = formatSignedPercent(value);
  const tone = text.startsWith("+")
    ? "text-[var(--pf-gain-text)]"
    : text.startsWith("-")
    ? "text-[var(--pf-loss-text)]"
    : "text-slate-500";
  return <span translate="no" className={`tabular-nums ${tone} ${className}`}>{text}</span>;
}
