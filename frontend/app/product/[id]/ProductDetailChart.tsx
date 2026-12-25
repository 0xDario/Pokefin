"use client";

import dynamic from "next/dynamic";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { EarlyClickRecorder, replayEarlyClicks } from "../../components/EarlyClicks";
import {
  ChartTimeframe,
  PriceHistoryEntry,
  ProductReturnMetrics,
  SalesHistoryEntry,
} from "../../components/ProductPrices/types";
import { logCaughtError } from "../../lib/logger";

const CHART_HEIGHT = 320;

// Recharts (~109 KB gzip) is fetched only when a chart actually mounts.
// The import specifier must match the other chart wrappers so all of them
// share a single async chunk - see app/components/charts/ChartBundle.tsx.
const PriceChart = dynamic(
  () => import("../../components/charts/ChartBundle").then((m) => m.PriceChart),
  {
    ssr: false,
    loading: () => (
      <div
        className="w-full animate-pulse rounded-lg border border-slate-200 bg-slate-100"
        style={{ height: CHART_HEIGHT }}
      />
    ),
  }
);

const TIMEFRAMES: ChartTimeframe[] = ["7D", "1M", "3M", "6M", "1Y"];

interface ProductDetailChartProps {
  productId: number;
  /** Null when the server could not read it; the visitor can then load it here. */
  history: PriceHistoryEntry[] | null;
  releaseDate?: string;
  salesHistory?: SalesHistoryEntry[];
  /** The figures in the tiles above, which the chart repeats (see PriceChart). */
  returns?: ProductReturnMetrics | null;
  maxDrawdown1Y: number | null;
  priceWithheld: boolean;
}

export default function ProductDetailChart({
  productId,
  history: serverHistory,
  releaseDate,
  salesHistory,
  returns,
  maxDrawdown1Y,
  priceWithheld,
}: ProductDetailChartProps) {
  const [timeframe, setTimeframe] = useState<ChartTimeframe>("3M");
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => replayEarlyClicks(rootRef.current), []);
  const radios = useRef<Partial<Record<ChartTimeframe, HTMLButtonElement | null>>>({});

  // A radio group is one Tab stop; the arrow keys move the selection.
  const handleKeyDown = (event: KeyboardEvent) => {
    const last = TIMEFRAMES.length - 1;
    const current = TIMEFRAMES.indexOf(timeframe);
    const next = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowDown: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      ArrowUp: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setTimeframe(TIMEFRAMES[next]);
    radios.current[TIMEFRAMES[next]]?.focus();
  };

  const [loadedHistory, setLoadedHistory] = useState<PriceHistoryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const history = serverHistory ?? loadedHistory;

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
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-sm font-semibold text-slate-900">Price History</h2>
        <div
          role="radiogroup"
          aria-label="Chart timeframe"
          onKeyDown={handleKeyDown}
          className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5"
        >
          {TIMEFRAMES.map((tf) => {
            const active = timeframe === tf;
            return (
              <button
                key={tf}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                ref={(node) => {
                  radios.current[tf] = node;
                }}
                onClick={() => setTimeframe(tf)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold tabular-nums transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
                  active
                    ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                {tf}
              </button>
            );
          })}
        </div>
      </div>

      {history !== null && history.length > 1 ? (
        <PriceChart
          data={history}
          range={timeframe}
          height={CHART_HEIGHT}
          releaseDate={releaseDate}
          salesHistory={salesHistory}
          returns={returns}
          maxDrawdown1Y={maxDrawdown1Y}
          priceWithheld={priceWithheld}
        />
      ) : (
        <div className="flex h-[320px] items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-sm text-slate-500">
          {history !== null ? (
            "Not enough price history yet for this product."
          ) : (
            <div role="status" className="px-4 text-center">
              <p>
                {loading
                  ? "Loading the price history…"
                  : "The price history could not be loaded."}
              </p>
              {!loading && (
                <button
                  type="button"
                  onClick={loadHistory}
                  className="mt-1 min-h-11 px-3 font-semibold text-[var(--pf-pokeblue)] underline"
                >
                  Try again
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
