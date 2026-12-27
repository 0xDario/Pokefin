"use client";

import Link from "next/link";
import { useRef } from "react";
import { loginPathWithNext } from "../../../lib/redirects";
import type { MoneyView } from "../../../lib/purchaseCurrency";
import { TOO_MANY_REQUESTS_MESSAGE } from "../../../lib/userMessages";
import LazyChart from "../../charts/LazyChart";
import ChartHeader from "./ChartHeader";
import type { PortfolioHistoryError, PortfolioHistoryPoint, PortfolioSummary, PortfolioTimeframe } from "../types";

interface PortfolioChartProps {
  /** In USD. */
  data: PortfolioHistoryPoint[];
  view: MoneyView;
  summary: PortfolioSummary;
  timeframe: PortfolioTimeframe;
  onTimeframeChange: (timeframe: PortfolioTimeframe) => void;
  height?: number;
  loading?: boolean;
  error?: PortfolioHistoryError | null;
  onRetry?: () => void;
}

const DEFAULT_HEIGHT = 250;

function PlotSkeleton() {
  return <div className="w-full animate-pulse rounded-md bg-slate-100" style={{ height: DEFAULT_HEIGHT }} />;
}

/** Not the empty state: the data exists but could not be loaded. */
function PortfolioChartError({ error, onRetry }: { error: PortfolioHistoryError; onRetry: () => void }) {
  const action = "px-4 py-2 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white rounded-lg";
  return (
    <div className="flex flex-col items-center justify-center gap-4 text-center" style={{ height: DEFAULT_HEIGHT }}>
      <p role="alert" className="text-rose-600">
        {error === "session-expired"
          ? "Your session has expired. Please sign in again."
          : error === "busy"
            ? TOO_MANY_REQUESTS_MESSAGE
            : "Could not load the chart. Please try again."}
      </p>
      {error === "session-expired" ? (
        <Link href={loginPathWithNext("/portfolio")} className={action}>
          Sign In
        </Link>
      ) : (
        <button type="button" onClick={onRetry} className={action}>
          Try Again
        </button>
      )}
    </div>
  );
}

/**
 * The card stays the same whatever the chart says, so a range button that was
 * pressed keeps the keyboard focus.
 */
export default function PortfolioChart({
  data,
  view,
  summary,
  timeframe,
  onTimeframeChange,
  height = DEFAULT_HEIGHT,
  loading = false,
  error = null,
  onRetry,
}: PortfolioChartProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const retry = () => {
    // The pressed button goes away. What it asks for is the chosen range.
    cardRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    onRetry?.();
  };

  return (
    <div ref={cardRef} className="bg-white rounded-lg shadow-lg p-4 md:p-6 print:break-inside-avoid">
      <ChartHeader timeframe={timeframe} onTimeframeChange={onTimeframeChange} />
      {error !== null ? (
        <PortfolioChartError error={error} onRetry={retry} />
      ) : data.length > 0 ? (
        // Reload of a range: keep the previous chart visible, dimmed, until the new
        // data arrives. Only the chart signals loading; the rest of the dashboard
        // stays mounted (F053).
        <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <LazyChart heightClassName="h-[250px]" placeholder={<PlotSkeleton />}>
            {({ PortfolioChartImpl }) => (
              <PortfolioChartImpl data={data} view={view} summary={summary} timeframe={timeframe} height={height} />
            )}
          </LazyChart>
        </div>
      ) : loading ? (
        // First load of a range: show the skeleton, not "No history".
        <PlotSkeleton />
      ) : (
        // Same reasoning as AllocationChart: without data there is only this text to
        // show, so there is no reason to load the Recharts chunk for it.
        <div className="h-48 flex items-center justify-center text-center text-slate-500">
          Add a holding to see what your collection is worth over time.
        </div>
      )}
    </div>
  );
}
