"use client";

import { useEffect, useRef, useState } from "react";
import ResponsivePriceChart, { PLACEHOLDER_HEIGHT_CLASSES } from "./ResponsivePriceChart";
import { ChartTimeframe, PriceHistoryEntry, ProductReturnMetrics } from "../types";

// Defers mounting the chart until it scrolls near the viewport. Because
// ResponsivePriceChart loads PriceChart through charts/LazyChart, this also
// defers the recharts *download* too, not just the render. The placeholder
// below must keep a non-zero height or the observer would never fire.

interface LazyPriceChartProps {
  data: PriceHistoryEntry[];
  range: ChartTimeframe;
  releaseDate?: string;
  /** The product's returns and price state, so the chart agrees with them (see PriceChart). */
  returns?: ProductReturnMetrics | null;
  priceWithheld?: boolean;
  /** Called when the chart takes the place of the grey box. */
  onDrawn?: () => void;
  className?: string;
}

export default function LazyPriceChart({
  data,
  range,
  releaseDate,
  returns,
  priceWithheld,
  onDrawn,
  className = "",
}: LazyPriceChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const node = containerRef.current;

    if (!node || isVisible) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "260px 0px" }
    );

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [isVisible]);

  return (
    <div ref={containerRef} className={className}>
      {isVisible ? (
        <ResponsivePriceChart
          data={data}
          range={range}
          releaseDate={releaseDate}
          returns={returns}
          priceWithheld={priceWithheld}
          onDrawn={onDrawn}
        />
      ) : (
        <div className={`${PLACEHOLDER_HEIGHT_CLASSES} w-full animate-pulse rounded-md border border-slate-200 bg-slate-100`} />
      )}
    </div>
  );
}
