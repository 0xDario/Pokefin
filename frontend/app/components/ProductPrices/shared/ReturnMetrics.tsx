import React from "react";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import { getReturnPercent, RETURN_WINDOW_DAYS } from "../../../lib/marketMath";
import {
  ChartTimeframe,
  PriceHistoryEntry,
  ProductReturnMetrics,
} from "../types";

interface ReturnMetricsProps {
  chartTimeframe: ChartTimeframe;
  returnMetrics?: ProductReturnMetrics | null;
  history?: PriceHistoryEntry[];
  /**
   * The product's guarded price. Null means the freshness guard withheld it,
   * which also disqualifies every return derived from it — without this the
   * local recompute below cannot tell "withheld" from "not supplied" and
   * quietly puts the numbers back.
   */
  usdPrice?: number | null;
  layout?: "vertical" | "horizontal";
  className?: string;
}

function getMetricLabels(chartTimeframe: ChartTimeframe) {
  if (chartTimeframe === "7D") return ["1D", "7D"] as const;
  if (chartTimeframe === "1M") return ["7D", "1M"] as const;
  if (chartTimeframe === "3M") return ["1M", "3M"] as const;
  if (chartTimeframe === "6M") return ["3M", "6M"] as const;
  return ["3M", "6M", "1Y"] as const;
}

export default function ReturnMetrics({
  chartTimeframe,
  returnMetrics,
  history,
  usdPrice,
  layout = "vertical",
  className = "",
}: ReturnMetricsProps) {
  const labels = getMetricLabels(chartTimeframe);
  const metrics = labels
    .map((label) => {
      const fromSummary = returnMetrics?.[label];
      let value = fromSummary ?? null;

      // Only fill a gap in the supplied metrics, never override a withheld
      // one: with no current price there is nothing to measure a return to.
      if (value === null && hasCurrentPrice({ usd_price: usdPrice })) {
        // Percent returns are the same in USD and CAD, so no conversion.
        value = getReturnPercent(history, RETURN_WINDOW_DAYS[label]);
      }

      if (value === null || Number.isNaN(value)) {
        return null;
      }

      const percentSign = value > 0 ? "+" : "";
      const colorClass =
        value > 0
          ? "text-[var(--pf-gain-text)]"
          : value < 0
          ? "text-[var(--pf-loss-text)]"
          : "text-slate-500";

      return (
        <p className="text-sm text-slate-600" key={label}>
          {label}:{" "}
          <span className={`font-bold ${colorClass}`}>
            {percentSign}
            {value.toFixed(2)}%
          </span>
        </p>
      );
    })
    .filter(Boolean);

  if (metrics.length === 0) return null;

  const layoutClass =
    layout === "horizontal"
      ? "flex flex-col gap-2 whitespace-nowrap sm:flex-row sm:flex-wrap sm:gap-x-3 sm:gap-y-1"
      : "space-y-1";

  return <div className={`${layoutClass} ${className}`}>{metrics}</div>;
}
