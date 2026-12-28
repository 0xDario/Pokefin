"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import LazyChart from "../../components/charts/LazyChart";
import RetryNotice from "../../components/RetryNotice";
import { EarlyClickRecorder, replayEarlyClicks } from "../../components/EarlyClicks";
import { TimeframeRadios } from "../../components/ProductPrices/controls/ChartTimeframeButtons";
import {
  ChartTimeframe,
  PriceHistoryEntry,
  Product,
  ProductReturnMetrics,
  SalesHistoryEntry,
} from "../../components/ProductPrices/types";
import { logCaughtError } from "../../lib/logger";
import { hasCurrentPrice, historyUpToPrice } from "../../lib/priceGuard";

interface ProductDetailChartProps {
  productId: number;
  /** Null when the server could not read it; the visitor can then load it here. */
  history: PriceHistoryEntry[] | null;
  releaseDate?: string;
  salesHistory?: SalesHistoryEntry[];
  /** The figures in the tiles above, which the chart repeats (see PriceChart). */
  returns?: ProductReturnMetrics | null;
  maxDrawdown1Y: number | null;
  /** The price above the chart, which ends with it. */
  product: Pick<Product, "usd_price" | "price_recorded_at">;
}

export default function ProductDetailChart({
  productId,
  history: serverHistory,
  releaseDate,
  salesHistory,
  returns,
  maxDrawdown1Y,
  product,
}: ProductDetailChartProps) {
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("3M");
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => replayEarlyClicks(rootRef.current), []);
  const [loadedHistory, setLoadedHistory] = useState<PriceHistoryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const history = useMemo(
    () => serverHistory ?? (loadedHistory && historyUpToPrice(loadedHistory, product)),
    [serverHistory, loadedHistory, product]
  );

  const loadHistory = async () => {
    setLoading(true);
    try {
      // Imported here because a page that has its history never needs it.
      const { fetchProductHistoryClient } = await import("../../lib/clientMarketData");
      setLoadedHistory(await fetchProductHistoryClient(productId, "1Y"));
    } catch (error) {
      logCaughtError("product_history_load_failed", error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div ref={rootRef}>
      <EarlyClickRecorder />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-3">
        <h2 className="text-sm font-semibold text-slate-900">Price History</h2>
        <TimeframeRadios selected={timeframe} onChange={setTimeframe} className="print:hidden" />
      </div>

      {history !== null && history.length > 1 ? (
        // The plot and the two lines above it, so that nothing below moves when the chart comes.
        <LazyChart heightClassName="h-[379px]">
          {({ PriceChart }) => (
            <PriceChart
              data={history}
              range={timeframe}
              height={320}
              releaseDate={releaseDate}
              salesHistory={salesHistory}
              returns={returns}
              maxDrawdown1Y={maxDrawdown1Y}
              priceWithheld={!hasCurrentPrice(product)}
            />
          )}
        </LazyChart>
      ) : (
        <div className="flex h-[320px] items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-sm text-slate-500">
          {history !== null ? (
            "Not enough price history yet for this product."
          ) : (
            <RetryNotice
              text="The price history could not be loaded."
              busy={loading}
              onRetry={loadHistory}
              className="px-4 text-center"
            />
          )}
        </div>
      )}
    </div>
  );
}
