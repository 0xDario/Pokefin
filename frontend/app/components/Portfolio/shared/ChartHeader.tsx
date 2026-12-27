import type { PortfolioTimeframe } from "../types";

const TIMEFRAMES: PortfolioTimeframe[] = ["7D", "1M", "3M", "6M", "1Y", "ALL"];

export interface ChartHeaderProps {
  timeframe: PortfolioTimeframe;
  onTimeframeChange: (timeframe: PortfolioTimeframe) => void;
}

/** The chart's title and ranges. Shown whatever the chart says, so that another range is always one click away. */
export default function ChartHeader({ timeframe, onTimeframeChange }: ChartHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
      <h2 className="text-lg font-semibold text-slate-900">Portfolio Value</h2>
      <div role="group" aria-label="Chart range" className="flex flex-wrap gap-1 print:hidden">
        {TIMEFRAMES.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => onTimeframeChange(option)}
            aria-pressed={timeframe === option}
            className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
              timeframe === option
                ? "bg-emerald-100 text-emerald-800"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}
