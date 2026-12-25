import { CURRENCY_SYMBOL, type CurrencyCode } from "../../lib/format";

export type MoneyAxis = {
  domain: [number, number];
  ticks: number[];
  /** Never gives two ticks of this axis the same label. */
  format: (value: number) => string;
};

/** The distance between ticks: 1, 2 or 5 times a power of ten, for four to eight of them. */
function niceStep(range: number): number {
  const rough = range / 2.5;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  return (rough >= 5 * magnitude ? 5 : rough >= 2 * magnitude ? 2 : 1) * magnitude;
}

/**
 * A value axis around `values`, not starting at zero. The labels are as short
 * as the distance between the ticks allows: "C$12.5k", but "C$1,060" when the
 * next tick is C$1,080.
 */
export function moneyAxis(values: number[], currency: CurrencyCode): MoneyAxis {
  const min = values.length > 0 ? Math.min(...values) : 0;
  const max = values.length > 0 ? Math.max(...values) : 100;
  // At least 1% on both sides, also for a flat line or a single point.
  const room = Math.max((max - min) * 0.1, max * 0.01, 0.05);
  const [low, high] = [Math.max(0, min - room), max + room];

  const step = niceStep(high - low);
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  // From whole numbers, so that adding up fractions leaves no 0.30000000000000004.
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const ticks = Array.from({ length: last - first + 1 }, (_, i) =>
    Number(((first + i) * step).toFixed(digits))
  );

  const top = ticks[ticks.length - 1];
  const [unit, suffix] =
    top >= 1e6 && step >= 1e4 ? [1e6, "M"] : top >= 1e4 && step >= 100 ? [1e3, "k"] : [1, ""];
  const decimals = unit === 1 ? (step < 1 ? 2 : 0) : Math.max(0, -Math.floor(Math.log10(step / unit)));
  const number = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return {
    domain: [ticks[0], top],
    ticks,
    format: (value) =>
      CURRENCY_SYMBOL[currency] + (value === 0 ? "0" : `${number.format(value / unit)}${suffix}`),
  };
}
