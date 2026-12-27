"use client";

import LazyChart from "../../charts/LazyChart";
import { PriceHistoryEntry, ChartTimeframe, ProductReturnMetrics } from "../types";

// Set by CSS breakpoints, so the first paint on a phone already has the right
// size, with nothing to measure (F073).
const CHART_HEIGHT_CLASSES = "h-[150px] md:h-[200px]";
/** The plot and the two lines above it: what is in the place of the chart until it is there. */
export const PLACEHOLDER_HEIGHT_CLASSES = "h-[209px] md:h-[259px]";

interface ResponsivePriceChartProps {
  data: PriceHistoryEntry[];
  range: ChartTimeframe;
  className?: string;
  releaseDate?: string;
  /** The product's returns and price state, so the chart agrees with them (see PriceChart). */
  returns?: ProductReturnMetrics | null;
  priceWithheld?: boolean;
  /** Called when the chart takes the place of the grey box. */
  onDrawn?: () => void;
}

/**
 * PriceChart with a plot of 150 px below the md breakpoint (768 px) and 200 px above it.
 */
export default function ResponsivePriceChart({
  data,
  range,
  className = "",
  releaseDate,
  returns,
  priceWithheld,
  onDrawn,
}: ResponsivePriceChartProps) {
  return (
    <div className={className}>
      <LazyChart heightClassName={PLACEHOLDER_HEIGHT_CLASSES}>
        {({ PriceChart }) => (
          <div ref={onDrawn}>
            <PriceChart
              data={data}
              range={range}
              heightClassName={CHART_HEIGHT_CLASSES}
              releaseDate={releaseDate}
              returns={returns}
              priceWithheld={priceWithheld}
            />
          </div>
        )}
      </LazyChart>
    </div>
  );
}
