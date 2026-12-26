import { useRef, type KeyboardEvent } from "react";
import { ChartTimeframe } from "../types";

interface ChartTimeframeButtonsProps {
  selected: ChartTimeframe;
  onChange: (timeframe: ChartTimeframe) => void;
}

const TIMEFRAMES: ChartTimeframe[] = ["7D", "1M", "3M", "6M", "1Y"];

/** The ranges of a chart. A radio group is one Tab stop; the arrow keys move the choice. */
export function TimeframeRadios({
  selected,
  onChange,
  className = "",
}: ChartTimeframeButtonsProps & { className?: string }) {
  const radios = useRef<Partial<Record<ChartTimeframe, HTMLButtonElement | null>>>({});

  const handleKeyDown = (event: KeyboardEvent) => {
    // Alt and the left arrow is Back in the browser.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const last = TIMEFRAMES.length - 1;
    const current = TIMEFRAMES.indexOf(selected);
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
    onChange(TIMEFRAMES[next]);
    radios.current[TIMEFRAMES[next]]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Chart timeframe"
      onKeyDown={handleKeyDown}
      className={`inline-flex flex-wrap rounded-lg border border-slate-300 bg-white p-0.5 ${className}`}
    >
      {TIMEFRAMES.map((timeframe) => {
        const active = selected === timeframe;
        return (
          <button
            key={timeframe}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            ref={(node) => {
              radios.current[timeframe] = node;
            }}
            onClick={() => onChange(timeframe)}
            className={`flex-1 sm:flex-initial px-3 py-1.5 rounded-md text-xs font-semibold tabular-nums transition-colors focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:ring-offset-1 ${
              active
                ? "bg-[var(--pf-pokeblue)] text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            {timeframe}
          </button>
        );
      })}
    </div>
  );
}

export default function ChartTimeframeButtons({ selected, onChange }: ChartTimeframeButtonsProps) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2 w-full sm:w-auto">
      <span aria-hidden="true" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Chart
      </span>
      <TimeframeRadios selected={selected} onChange={onChange} className="w-full sm:w-auto" />
    </div>
  );
}
