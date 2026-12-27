"use client";

import { useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  ResponsiveContainer,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Line,
  ComposedChart,
} from "recharts";
import { formatDateOnly, formatMoney, formatMonthDay } from "../../lib/format";
import { localDateKey, utcDateKey } from "../../lib/validation";
import { describeRate, rateForDay, valueOnDay, type DayRate, type MoneyView } from "../../lib/purchaseCurrency";
import { describeValues } from "./describeValues";
import { moneyAxis } from "./moneyAxis";
import type {
  PortfolioHistoryPoint,
  PortfolioSummary,
  PortfolioTimeframe,
} from "../Portfolio/types";
import type { ChartTooltipProps } from "./tooltipProps";

export type ValueToday = Pick<PortfolioSummary, "total_current_value" | "priced_products_count">;

export interface PortfolioChartImplProps {
  /** In USD. */
  data: PortfolioHistoryPoint[];
  view: MoneyView;
  /** What the page shows above the chart, in the currency of `view`. */
  summary: ValueToday;
  timeframe: PortfolioTimeframe;
  height?: number;
}

const RANGE_NAMES: Record<PortfolioTimeframe, string> = {
  "7D": "last 7 days",
  "1M": "last month",
  "3M": "last 3 months",
  "6M": "last 6 months",
  "1Y": "last year",
  "ALL": "since your first priced day",
};

// Module scope so Recharts gets the same component type on every render
// (review F056).
export function PortfolioTooltip({
  active,
  payload,
  label,
  currency,
  announceIn,
}: ChartTooltipProps & {
  currency: "USD" | "CAD";
  /** A live region that is always on the page. The tooltip itself comes and goes, so it would not be read out. */
  announceIn?: HTMLElement | null;
}) {
  if (!active || !payload?.length) return null;
  const value = payload[0].value;
  const point = payload[0].payload as
    | { rate?: DayRate | null; isPartial?: boolean; pricedProducts?: number; heldProducts?: number }
    | undefined;
  const announce = (text: string) => announceIn && createPortal(<span>{`${label}: ${text}`}</span>, announceIn);
  if (typeof value !== "number") return announce("no price");
  const coverage = point?.isPartial ? `, ${point.pricedProducts} of ${point.heldProducts} products priced` : "";
  return (
    // 11rem is what a 320 px phone has next to the value axis. Recharts never
    // starts a tooltip left of the axis, so a wider one ran off the screen.
    <div translate="yes" className="max-w-44 sm:max-w-xs bg-slate-900 text-white px-3 py-2 sm:px-4 sm:py-3 rounded-lg shadow-xl border-2 border-emerald-500">
      {announce(`${formatMoney(value, currency)}${coverage}`)}
      <p className="text-xs font-semibold text-slate-300 mb-1">{label}</p>
      <p className="text-lg font-bold">
        <span translate="no" className="text-emerald-400">{formatMoney(value, currency)}</span>
      </p>
      {point?.rate && <p className="text-xs text-slate-400">{`at ${describeRate(point.rate)}`}</p>}
      {point?.isPartial && (
        <p className="text-xs text-amber-300 mt-1">
          {`${point.pricedProducts} of ${point.heldProducts} products priced, so this day does not compare with the others`}
        </p>
      )}
    </div>
  );
}

/** A line needs two points: a day between two gaps, or the only day, is drawn as a dot. */
function LonelyPoint({ cx, cy, payload }: { cx?: number; cy?: number; payload?: { isLonely?: boolean } }) {
  if (!payload?.isLonely || cx == null || cy == null) return null;
  return <circle cx={cx} cy={cy} r={4} fill="#22c55e" stroke="#fff" strokeWidth={2} />;
}

/**
 * What the portfolio was worth on that day, in the currency of `view`. Today is
 * the Total Value on the page: that one converts the price of each unit and
 * rounds it to cents, so converting the total here would give another amount.
 * Unless the two cover different products.
 */
export function chartValue(point: PortfolioHistoryPoint, view: MoneyView, summary: ValueToday): number | null {
  return point.date === utcDateKey() && point.value !== null && point.priced_products === summary.priced_products_count
    ? summary.total_current_value
    : valueOnDay(point.value, point.date, view);
}

/**
 * The days as the visitor is told them. The database ends on its own today, the
 * UTC day, which in the evening in Canada is tomorrow. That last value is the
 * Total Value on the page, so it is the one that stands for the visitor's today,
 * and the point before it, which has that date, goes. The chart is never drawn
 * on the server (LazyChart), so the visitor's clock can decide.
 */
export function nameDays(
  points: PortfolioHistoryPoint[],
  today = localDateKey()
): Array<{ point: PortfolioHistoryPoint; day: string }> {
  const last = points.at(-1);
  if (!last || last.date <= today) return points.map((point) => ({ point, day: point.date }));
  return points
    .filter((point) => point === last || point.date < today)
    .map((point) => ({ point, day: point === last ? today : point.date }));
}

/**
 * Recharts implementation of PortfolioChart. Only reachable through the
 * lazily-loaded ChartBundle chunk - import the wrapper in
 * components/Portfolio/shared/PortfolioChart.tsx instead of this file.
 */
export default function PortfolioChartImpl({
  data,
  view,
  summary,
  timeframe,
  height = 250,
}: PortfolioChartImplProps) {
  const summaryId = useId();
  const [liveRegion, setLiveRegion] = useState<HTMLElement | null>(null);
  const days = useMemo(() => nameDays(data), [data]);
  const chartData = useMemo(() => {
    // A year or more: without the year, two days would have the same name.
    const formatDay = days.length > 365 ? formatDateOnly : formatMonthDay;
    return days.map(({ point, day }, i) => ({
      date: formatDay(day),
      value: chartValue(point, view, summary),
      rate: view.currency === "CAD" ? rateForDay(point.date, view) : null,
      isLonely: (days[i - 1]?.point.value ?? null) === null && (days[i + 1]?.point.value ?? null) === null,
      pricedProducts: point.priced_products,
      heldProducts: point.held_products,
      // A day valued from only some of the holdings is not comparable to a day
      // valued from all of them: a product going stale drops the line by its
      // whole value and reads as a loss that never happened. The point is
      // still plotted — dropping it would blank stretches where most holdings
      // are priced perfectly well — but it is marked, so the chart never
      // silently passes partial coverage off as the portfolio total. A day
      // without any price has no point, so there is nothing to compare.
      isPartial:
        point.value !== null &&
        point.priced_products !== undefined &&
        point.held_products !== undefined &&
        point.priced_products < point.held_products,
    }));
  }, [days, view, summary]);

  const partialDays = useMemo(
    () => chartData.filter((point) => point.isPartial).length,
    [chartData]
  );

  const values = useMemo(
    () => chartData.map((d) => d.value).filter((value): value is number => value !== null),
    [chartData]
  );
  const axis = useMemo(() => moneyAxis(values, view.currency), [values, view.currency]);

  // A series of points that are all null is not an empty series: it would plot
  // a blank canvas, which reads as a rendering fault rather than as "nothing
  // here could be valued".
  if (values.length === 0) {
    return (
      <div className="h-48 flex items-center justify-center text-slate-500">
        No current prices for this period
      </div>
    );
  }

  return (
    <>
      <p id={summaryId} className="sr-only">
        {describeValues(days.map(({ day }) => ({ date: day })), chartData.map(({ value }) => value), view.currency)}
      </p>
      <p ref={setLiveRegion} role="status" className="sr-only" />

      {/* See PriceChart for translate="no". */}
      <div translate="no" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={chartData}
            margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
            aria-label={`Portfolio value, ${RANGE_NAMES[timeframe]}`}
            aria-describedby={summaryId}
          >
            <defs>
              <linearGradient id="portfolioArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#22c55e" stopOpacity={0.15} />
                <stop offset="95%" stopColor="#22c55e" stopOpacity={0.01} />
              </linearGradient>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              stroke="#e2e8f0"
              strokeOpacity={0.5}
              vertical={false}
            />

            <XAxis
              dataKey="date"
              tick={{ fill: "#64748b", fontSize: 11 }}
              tickLine={{ stroke: "#cbd5e1" }}
              axisLine={{ stroke: "#cbd5e1" }}
              interval="preserveStartEnd"
              minTickGap={30}
            />

            <YAxis
              domain={axis.domain}
              ticks={axis.ticks}
              tick={{ fill: "#64748b", fontSize: 11 }}
              tickLine={{ stroke: "#cbd5e1" }}
              axisLine={{ stroke: "#cbd5e1" }}
              tickFormatter={axis.format}
              width={68}
            />

            <Tooltip
              // A day without a price is read out as one.
              filterNull={false}
              content={<PortfolioTooltip currency={view.currency} announceIn={liveRegion} />}
              cursor={{
                stroke: "#22c55e",
                strokeWidth: 1,
                strokeDasharray: "5 5",
              }}
            />

            <Area
              type="monotone"
              dataKey="value"
              stroke="none"
              fillOpacity={1}
              fill="url(#portfolioArea)"
            />

            <Line
              type="monotone"
              dataKey="value"
              stroke="#22c55e"
              strokeWidth={2.5}
              dot={LonelyPoint}
              activeDot={{ r: 5, fill: "#22c55e", stroke: "#fff", strokeWidth: 2 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {values.length > 1 && (
        <p className="mt-2 text-xs text-slate-500">
          Based on the holdings you have now. What you sold or deleted is not in the past values.
        </p>
      )}

      {values.length === 1 && (
        <p className="mt-2 text-sm text-slate-600">
          {data.some(({ value, held_products = 0 }) => value === null && held_products > 0)
            ? "We have prices for your holdings on only one day of this period, so there is no line yet."
            : "One day has a value so far. The line starts on the day you bought your first holding and grows every day."}
        </p>
      )}

      {partialDays > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          {`On ${partialDays} ${
            partialDays === 1 ? "day" : "days"
          }, only part of the portfolio had a price. A jump there can come from the missing prices or from something you bought that day, not only from the market. Tap or hover over a day to see how much was priced.`}
        </p>
      )}
    </>
  );
}
