"use client";

import dynamic from "next/dynamic";
import { PriceHistoryEntry, ChartTimeframe, ProductReturnMetrics } from "../types";

// One height for the skeleton and the chart, set by CSS breakpoints, so the
// first paint on a phone is already 150 px, with nothing to measure (F073).
const CHART_HEIGHT_CLASSES = "h-[150px] md:h-[200px]";

// Recharts (~109 KB gzip) is fetched only when a chart actually mounts.
// The import specifier must match the other chart wrappers so all of them
// share a single async chunk - see app/components/charts/ChartBundle.tsx.
const PriceChart = dynamic(
  () => import("../../charts/ChartBundle").then((m) => m.PriceChart),
  {
    ssr: false,
    loading: () => (
      <div
        className={`${CHART_HEIGHT_CLASSES} w-full animate-pulse rounded-md border border-slate-200 bg-slate-100`}
      />
    ),
  }
);

interface ResponsivePriceChartProps {
  data: PriceHistoryEntry[];
  range: ChartTimeframe;
  className?: string;
  releaseDate?: string;
  /** The product's returns and price state, so the chart agrees with them (see PriceChart). */
  returns?: ProductReturnMetrics | null;
  priceWithheld?: boolean;
}

/**
 * PriceChart at 150 px below the md breakpoint (768 px) and 200 px above it.
 */
export default function ResponsivePriceChart({
  data,
  range,
  className = "",
  releaseDate,
  returns,
  priceWithheld,
}: ResponsivePriceChartProps) {
  return (
    <div className={className}>
      <PriceChart
        data={data}
        range={range}
        heightClassName={CHART_HEIGHT_CLASSES}
        releaseDate={releaseDate}
        returns={returns}
        priceWithheld={priceWithheld}
      />
    </div>
  );
}
