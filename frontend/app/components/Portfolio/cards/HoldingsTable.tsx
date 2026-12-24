"use client";

import { useState, useMemo } from "react";
import { calculateHoldingPerformance } from "../../../lib/portfolio";
import HoldingCard from "./HoldingCard";
import type { HoldingWithProduct, HoldingSortBy, HoldingSortDirection } from "../types";

interface SortButtonProps {
  field: HoldingSortBy;
  label: string;
  active: boolean;
  direction: HoldingSortDirection;
  onSort: (field: HoldingSortBy) => void;
}

// Module scope on purpose: a component declared inside HoldingsTable was a new
// type on every render, so React remounted all five buttons on each sort click
// and keyboard focus fell back to <body> (review F056).
function SortButton({ field, label, active, direction, onSort }: SortButtonProps) {
  return (
    <button
      type="button"
      onClick={() => onSort(field)}
      aria-pressed={active}
      className={`text-xs font-medium px-2 py-1 rounded ${
        active
          ? "bg-blue-50 text-[var(--pf-pokeblue-strong)]"
          : "text-slate-500 hover:bg-slate-100"
      }`}
    >
      {label}
      {active && (
        <span className="ml-1">{direction === "asc" ? "↑" : "↓"}</span>
      )}
    </button>
  );
}

const SORT_FIELDS: ReadonlyArray<{ field: HoldingSortBy; label: string }> = [
  { field: "purchase_date", label: "Date" },
  { field: "name", label: "Name" },
  { field: "value", label: "Value" },
  { field: "gain_loss", label: "G/L" },
  { field: "gain_loss_percent", label: "G/L %" },
];

interface HoldingsTableProps {
  holdings: HoldingWithProduct[];
  currency?: "USD" | "CAD";
  exchangeRate?: number;
  onEdit: (holding: HoldingWithProduct) => void;
  onDelete: (holdingId: number) => void;
}

export default function HoldingsTable({
  holdings,
  currency = "USD",
  exchangeRate = 1.36,
  onEdit,
  onDelete,
}: HoldingsTableProps) {
  const [sortBy, setSortBy] = useState<HoldingSortBy>("purchase_date");
  const [sortDirection, setSortDirection] = useState<HoldingSortDirection>("desc");

  const sortedHoldings = useMemo(() => {
    return [...holdings].sort((a, b) => {
      const perfA = calculateHoldingPerformance(a);
      const perfB = calculateHoldingPerformance(b);

      let comparison = 0;
      let valueA: number | null = null;
      let valueB: number | null = null;

      switch (sortBy) {
        case "name":
          const nameA = a.products?.sets?.name || "";
          const nameB = b.products?.sets?.name || "";
          comparison = nameA.localeCompare(nameB);
          break;
        case "value":
          valueA = perfA.current_value;
          valueB = perfB.current_value;
          break;
        case "gain_loss":
          valueA = perfA.gain_loss;
          valueB = perfB.gain_loss;
          break;
        case "gain_loss_percent":
          valueA = perfA.gain_loss_percent;
          valueB = perfB.gain_loss_percent;
          break;
        case "purchase_date":
          comparison = a.purchase_date.localeCompare(b.purchase_date);
          break;
      }

      // Unknown valuations sort last in either direction. Treating them as
      // zero would make a missing price look like a total loss.
      if (valueA === null && valueB !== null) return 1;
      if (valueA !== null && valueB === null) return -1;
      if (valueA !== null && valueB !== null) {
        comparison = valueA - valueB;
      }

      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [holdings, sortBy, sortDirection]);

  const handleSort = (newSortBy: HoldingSortBy) => {
    if (sortBy === newSortBy) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortBy(newSortBy);
      setSortDirection("desc");
    }
  };

  if (holdings.length === 0) {
    return (
      <div className="bg-white rounded-lg shadow-lg p-8 text-center">
        <svg
          className="w-16 h-16 mx-auto text-slate-300 mb-4"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.5}
            d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
          />
        </svg>
        <h3 className="text-lg font-semibold text-slate-900 mb-2">
          No holdings yet
        </h3>
        <p className="text-slate-500">
          Add your first holding to start tracking your portfolio.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-lg shadow-lg">
      {/* Header */}
      <div className="p-4 border-b border-slate-200">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-900">
            Holdings ({holdings.length})
          </h2>
          <div className="flex flex-wrap gap-1">
            {SORT_FIELDS.map(({ field, label }) => (
              <SortButton
                key={field}
                field={field}
                label={label}
                active={sortBy === field}
                direction={sortDirection}
                onSort={handleSort}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Holdings List */}
      <div className="p-4 grid gap-4 md:grid-cols-2">
        {sortedHoldings.map((holding) => (
          <HoldingCard
            key={holding.id}
            holding={holding}
            currency={currency}
            exchangeRate={exchangeRate}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        ))}
      </div>
    </div>
  );
}
