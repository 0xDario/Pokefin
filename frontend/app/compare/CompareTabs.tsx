"use client";

import type { KeyboardEvent } from "react";

export type CompareTabId = "comparison" | "shopify-margin" | "market-margin";

export const COMPARE_TABS: ReadonlyArray<{
  id: CompareTabId;
  label: string;
  title: string;
  description: string;
}> = [
  {
    id: "comparison",
    label: "Price comparison",
    title: "Shopify vs Market Comparison",
    description: "Your prices against the market. Sort any column to explore.",
  },
  {
    id: "shopify-margin",
    label: "Shopify margin",
    title: "Shopify Margin Table",
    description: "Your Shopify price against your cost. Sorted by lowest margin first.",
  },
  {
    id: "market-margin",
    label: "Market margin",
    title: "Market Margin Table",
    description: "The market price against your cost. Sorted by lowest margin first.",
  },
];

export const compareTabDomId = (id: CompareTabId) => `compare-tab-${id}`;
export const comparePanelDomId = (id: CompareTabId) => `compare-panel-${id}`;

/**
 * WAI-ARIA tabs (automatic activation): Left/Right/Home/End move and select,
 * only the selected tab is in the tab order.
 */
export default function CompareTabs({
  active,
  onChange,
}: {
  active: CompareTabId;
  onChange: (next: CompareTabId) => void;
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = COMPARE_TABS.length;
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % count;
    else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    if (next === -1) return;
    event.preventDefault();
    onChange(COMPARE_TABS[next].id);
    // Move focus with the selection. The tab buttons are siblings.
    const tabs =
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Seller tool tables"
      className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1"
    >
      {COMPARE_TABS.map((tab, index) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={compareTabDomId(tab.id)}
            aria-selected={selected}
            aria-controls={selected ? comparePanelDomId(tab.id) : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] ${
              selected
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
