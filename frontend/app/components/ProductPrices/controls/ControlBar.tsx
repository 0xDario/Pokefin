"use client";

import { useId, useRef, useState } from "react";
import GenerationFilter from "./GenerationFilter";
import ProductTypeFilter from "./ProductTypeFilter";
import AgeFilter from "./AgeFilter";
import SearchInput from "./SearchInput";
import ChartTimeframeButtons from "./ChartTimeframeButtons";
import { CurrencyNotice, ExchangeRateNote } from "./CurrencySelector";
import { ChartTimeframe } from "../types";

interface AgeFilterOption {
  label: string;
  value: string;
}

interface ControlBarProps {
  selectedGeneration: string;
  availableGenerations: string[];
  onGenerationChange: (generation: string) => void;
  selectedProductType?: string;
  availableProductTypes?: string[];
  onProductTypeChange?: (productType: string) => void;
  searchTerm: string;
  onSearchChange: (term: string) => void;
  selectedAgeFilter?: string;
  ageFilterOptions?: AgeFilterOption[];
  onAgeFilterChange?: (ageFilter: string) => void;
  chartTimeframe: ChartTimeframe;
  onChartTimeframeChange: (timeframe: ChartTimeframe) => void;
  showChartTimeframe?: boolean;
  showProductTypeFilter?: boolean;
}

function FunnelIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 4h14l-5.5 7v5l-3 1.5v-6.5L3 4Z" />
    </svg>
  );
}

function ChevronIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 7 5 5 5-5" />
    </svg>
  );
}

export default function ControlBar({
  selectedGeneration,
  availableGenerations,
  onGenerationChange,
  selectedProductType = "all",
  availableProductTypes = [],
  onProductTypeChange = () => {},
  searchTerm,
  onSearchChange,
  selectedAgeFilter,
  ageFilterOptions,
  onAgeFilterChange,
  chartTimeframe,
  onChartTimeframeChange,
  showChartTimeframe = true,
  showProductTypeFilter = true,
}: ControlBarProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Count only genuine filters (not view prefs like timeframe/currency).
  const activeFilterCount = [
    selectedGeneration !== "all",
    showProductTypeFilter && selectedProductType !== "all",
    searchTerm.trim().length > 0,
    selectedAgeFilter !== undefined && selectedAgeFilter !== "all",
  ].filter(Boolean).length;

  // The control that was used disappears with the panel, so hand the focus back
  // to the trigger. That also closes a phone's keyboard, which covers the results.
  const closeDrawer = () => {
    setDrawerOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 md:p-4 shadow-sm">
      {/* Mobile trigger bar */}
      <button
        ref={triggerRef}
        data-filters-toggle
        type="button"
        onClick={() => setDrawerOpen((open) => !open)}
        aria-expanded={drawerOpen}
        aria-controls={panelId}
        className="md:hidden print:hidden flex w-full items-center justify-between gap-2 text-sm font-semibold text-slate-700"
      >
        <span className="flex items-center gap-2">
          <FunnelIcon />
          Filters
          {activeFilterCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-[var(--pf-pokeball)] text-white text-xs font-bold tabular-nums">
              {activeFilterCount}
            </span>
          )}
        </span>
        <ChevronIcon
          className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
            drawerOpen ? "rotate-180" : ""
          }`}
        />
      </button>

      {/* On a phone the reason prices are not in CAD is inside the closed
          panel. */}
      {!drawerOpen && <CurrencyNotice className="mt-2 md:hidden" />}

      {/* Filter panel: collapsible on mobile, always open on md+.
          Animates grid-template-rows 0fr -> 1fr instead of max-height, so
          the close animation starts moving at once (a 1000px limit showed
          no change for the first half of the close). The spacing lives on an
          inner element so the collapsed row is truly 0px tall. `invisible`
          while closed keeps the collapsed controls out of the tab order;
          visibility is in the transition list so it flips only after the
          close animation. Clipped, not overflow-hidden: that box can still be
          scrolled, so a press on "Done" during the opening moved the button
          from under the finger and was lost. Paper shows what was chosen. */}
      <div
        id={panelId}
        className={`grid transition-[grid-template-rows,opacity,visibility] duration-200 ease-out md:visible md:grid-rows-[1fr] md:opacity-100 md:transition-none print:visible print:grid-rows-[1fr] print:opacity-100 print:transition-none ${
          drawerOpen
            ? "visible grid-rows-[1fr] opacity-100"
            : "invisible grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="min-h-0 min-w-0 overflow-clip md:overflow-visible">
          <div className="pt-3 md:pt-0">
            <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-end md:gap-x-5 md:gap-y-3 print:flex-row print:flex-wrap print:items-end">
              <GenerationFilter
                selectedGeneration={selectedGeneration}
                availableGenerations={availableGenerations}
                onChange={onGenerationChange}
              />

              {showProductTypeFilter && (
                <ProductTypeFilter
                  selectedProductType={selectedProductType}
                  availableProductTypes={availableProductTypes}
                  onChange={onProductTypeChange}
                />
              )}

              <SearchInput value={searchTerm} onChange={onSearchChange} onEnter={closeDrawer} />

              {selectedAgeFilter !== undefined &&
                ageFilterOptions &&
                onAgeFilterChange && (
                  <AgeFilter
                    selectedAgeFilter={selectedAgeFilter}
                    options={ageFilterOptions}
                    onChange={onAgeFilterChange}
                  />
                )}

              {showChartTimeframe && (
                <ChartTimeframeButtons
                  selected={chartTimeframe}
                  onChange={onChartTimeframeChange}
                />
              )}

              <div className="md:ml-auto">
                <ExchangeRateNote />
              </div>
            </div>

            {/* Mobile only. */}
            <button
              type="button"
              onClick={closeDrawer}
              className="md:hidden print:hidden mt-3 w-full rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] text-white py-2 text-sm font-semibold transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
