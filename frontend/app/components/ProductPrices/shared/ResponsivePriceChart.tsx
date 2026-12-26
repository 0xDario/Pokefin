"use client";

import LazyChart from "../../charts/LazyChart";
import { PriceHistoryEntry, ChartTimeframe, ProductReturnMetrics } from "../types";

// One height for the skeleton and the chart, set by CSS breakpoints, so the
// first paint on a phone is already 150 px, with nothing to measure (F073).
const CHART_HEIGHT_CLASSES = "h-[150px] md:h-[200px]";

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
      <LazyChart heightClassName={CHART_HEIGHT_CLASSES}>
        {({ PriceChart }) => (
          <PriceChart
            data={data}
            range={range}
            heightClassName={CHART_HEIGHT_CLASSES}
            releaseDate={releaseDate}
            returns={returns}
            priceWithheld={priceWithheld}
          />
        )}
      </LazyChart>
    </div>
  );
}
