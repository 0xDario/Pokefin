import { useId } from "react";
import { ChartTimeframe, SortBy, SortDirection, ViewMode } from "../types";

interface SortControlsProps {
  sortKey: SortBy;
  sortDirection: SortDirection;
  viewMode: ViewMode;
  /** What "Change" compares: the range picked for the charts. */
  chartTimeframe: ChartTimeframe;
  onSortChange: (key: SortBy, direction: SortDirection) => void;
  onViewModeChange: (mode: ViewMode) => void;
}

const SORT_KEYS: Array<{ key: SortBy; label: string }> = [
  { key: "release_date", label: "Release Date" },
  { key: "price", label: "Price" },
  { key: "change", label: "Change" },
  { key: "volume", label: "Volume" },
];

const VIEW_MODES: Array<{ key: ViewMode; label: string }> = [
  { key: "type_grouped", label: "By Type" },
  { key: "grouped", label: "By Set" },
  { key: "flat", label: "Flat" },
];

export default function SortControls({
  sortKey,
  sortDirection,
  viewMode,
  chartTimeframe,
  onSortChange,
  onViewModeChange,
}: SortControlsProps) {
  const baseId = useId();

  const handleSortClick = (key: SortBy) => {
    if (sortKey === key) {
      onSortChange(key, sortDirection === "asc" ? "desc" : "asc");
    } else {
      onSortChange(key, "desc");
    }
  };

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      {/* Sort */}
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
        <span id={`${baseId}-sort`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Sort by
        </span>
        <div
          role="group"
          aria-labelledby={`${baseId}-sort`}
          className="grid grid-cols-2 rounded-lg border border-slate-300 bg-white p-0.5 min-[380px]:inline-flex min-[380px]:flex-wrap"
        >
          {SORT_KEYS.map(({ key, label }) => {
            const active = sortKey === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleSortClick(key)}
                aria-pressed={active}
                className={`flex-1 sm:flex-none px-2 sm:px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
                  active
                    ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                <span>{key === "change" ? `${chartTimeframe} ${label}` : label}</span>
                {active && (
                  <span className="ml-1 inline-block">
                    {sortDirection === "asc" ? "↑" : "↓"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* View */}
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
        <span id={`${baseId}-view`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          View
        </span>
        <div
          role="group"
          aria-labelledby={`${baseId}-view`}
          className="inline-flex flex-wrap rounded-lg border border-slate-300 bg-white p-0.5"
        >
          {VIEW_MODES.map(({ key, label }) => {
            const active = viewMode === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onViewModeChange(key)}
                aria-pressed={active}
                className={`flex-1 sm:flex-none px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
                  active
                    ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
