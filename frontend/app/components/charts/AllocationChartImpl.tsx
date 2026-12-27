"use client";

import { useMemo } from "react";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";
import { formatMoney } from "../../lib/format";
import { calculateHoldingPerformance } from "../../lib/portfolio";
import type { MoneyView } from "../../lib/purchaseCurrency";
import type { HoldingWithProduct, AllocationItem } from "../Portfolio/types";
import type { ChartTooltipProps } from "./tooltipProps";

export interface AllocationChartImplProps {
  holdings: HoldingWithProduct[];
  view: MoneyView;
  groupBy?: "set" | "product_type";
}

// One per named slice, so no two of them look the same.
const COLORS = [
  "#3b82f6", // blue
  "#22c55e", // green
  "#f59e0b", // amber
  "#ef4444", // red
  "#8b5cf6", // purple
  "#06b6d4", // cyan
];
const OTHER_COLOR = "#94a3b8"; // slate

/** The largest groups by name, and the rest together in one grey slice. */
export function toAllocation(groups: Map<string, number>, noun: string): AllocationItem[] {
  const sorted = [...groups].sort(([, a], [, b]) => b - a);
  const total = sorted.reduce((sum, [, value]) => sum + value, 0);
  const toItem = (name: string, value: number, color: string): AllocationItem => ({
    name,
    value,
    percentage: total > 0 ? (value / total) * 100 : 0,
    color,
  });
  const items = sorted.slice(0, COLORS.length).map(([name, value], i) => toItem(name, value, COLORS[i]));
  const rest = sorted.slice(COLORS.length);
  if (rest.length > 0) {
    const value = rest.reduce((sum, [, v]) => sum + v, 0);
    items.push(toItem(`${rest.length} other ${noun}${rest.length === 1 ? "" : "s"}`, value, OTHER_COLOR));
  }
  return items;
}

// Module scope so Recharts gets the same component type on every render
// (review F056). Recharts clones this element and injects active/payload.
export function AllocationTooltip({
  active,
  payload,
  currency,
}: ChartTooltipProps & { currency: "USD" | "CAD" }) {
  if (!active || !payload || payload.length === 0) return null;
  const data = payload[0].payload as AllocationItem;
  return (
    // The border shows in a contrast theme only: there the fill is the page's colour.
    <div className="bg-slate-900 text-white px-4 py-3 rounded-lg shadow-xl border border-slate-900">
      <p className="font-semibold mb-1">{data.name}</p>
      <p translate="no" className="text-sm">{formatMoney(data.value, currency)}</p>
      <p translate="no" className="text-xs text-slate-400">{`${data.percentage.toFixed(1)}%`}</p>
    </div>
  );
}

/**
 * Recharts implementation of AllocationChart. Only reachable through the
 * lazily-loaded ChartBundle chunk - import the wrapper in
 * components/Portfolio/shared/AllocationChart.tsx instead of this file.
 */
export default function AllocationChartImpl({
  holdings,
  view,
  groupBy = "set",
}: AllocationChartImplProps) {
  // One pass over the holdings produces both the slices and the count of what
  // had to be left out: two memos calling calculateHoldingPerformance over the
  // same list did the arithmetic twice and let the two answers drift.
  const { allocationData, unpricedCount, unavailableCount } = useMemo(() => {
    const groupMap = new Map<string, number>();
    let unpriced = 0;
    let unavailable = 0;

    for (const holding of holdings) {
      const value = calculateHoldingPerformance(holding, view).current_value;
      if (value === null) {
        unpriced += 1;
        if (holding.products?.price_unavailable) unavailable += 1;
        continue;
      }

      let groupName: string;
      if (groupBy === "set") {
        groupName = holding.products?.sets?.name || "Unknown Set";
      } else {
        groupName = holding.products?.product_types?.label ||
                    holding.products?.product_types?.name ||
                    "Unknown Type";
      }

      const existing = groupMap.get(groupName) || 0;
      groupMap.set(groupName, existing + value);
    }

    return {
      allocationData: toAllocation(groupMap, groupBy === "set" ? "set" : "type"),
      unpricedCount: unpriced,
      unavailableCount: unavailable,
    };
  }, [holdings, groupBy, view]);

  // Only an allocation with nothing in it is worth suppressing. An unpriced
  // holding is excluded from the slices and reported underneath — hiding the
  // whole breakdown would throw away every holding that is priced.
  if (holdings.length === 0 || allocationData.length === 0) {
    return (
      <div className="bg-white rounded-lg shadow-lg p-4 md:p-6 h-full flex flex-col">
        <h2 className="text-lg font-semibold text-slate-900 mb-4">
          {`Allocation by ${groupBy === "set" ? "Set" : "Product Type"}`}
        </h2>
        <div className="flex-1 flex items-center justify-center text-slate-500">
          {holdings.length === 0
            ? "No holdings to display"
            : unavailableCount > 0
              ? "Current prices could not be loaded"
              : "No current prices available"}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg shadow-lg p-4 md:p-6 h-full flex flex-col">
      <h2 className="text-lg font-semibold text-slate-900 mb-4">
        {`Allocation by ${groupBy === "set" ? "Set" : "Product Type"}`}
      </h2>

      <div className="flex-1 flex flex-col items-center justify-center gap-4">
        {/* The legend below says the same in words, so the pie is neither read
            out nor a stop for the Tab key. */}
        <div aria-hidden="true" className="w-full h-32">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart accessibilityLayer={false}>
              <Pie
                rootTabIndex={-1}
                data={allocationData}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={35}
                outerRadius={55}
                paddingAngle={2}
              >
                {allocationData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip content={<AllocationTooltip currency={view.currency} />} />
            </PieChart>
          </ResponsiveContainer>
        </div>

        <ul aria-label="Allocation legend" className="w-full space-y-1">
          {allocationData.map((item) => (
            <li key={item.color} className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0 forced-color-adjust-none"
                  style={{ backgroundColor: item.color }}
                ></span>
                <span className="text-slate-700 truncate">
                  {item.name}
                </span>
              </div>
              <span translate="no" className="text-slate-500 ml-2 flex-shrink-0">
                {`${item.percentage.toFixed(1)}%`}
              </span>
            </li>
          ))}
        </ul>

        {unpricedCount > 0 && (
          <p className="w-full text-xs text-slate-500">
            {`${unpricedCount} ${unpricedCount === 1 ? "holding" : "holdings"} left out: ${
              unavailableCount > 0 ? "price not loaded" : "no current price"
            }`}
          </p>
        )}
      </div>
    </div>
  );
}
