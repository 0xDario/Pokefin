"use client";

import type { ReactNode } from "react";
import type { MoneyView } from "../../../lib/purchaseCurrency";
import LazyChart from "../../charts/LazyChart";
import type { HoldingWithProduct } from "../types";

interface AllocationChartProps {
  holdings: HoldingWithProduct[];
  view: MoneyView;
  groupBy?: "set" | "product_type";
}

// Mirrors the impl's card shell (heading + pie block + legend block) so
// swapping in the real chart does not shift the dashboard grid. The heading is
// a placeholder bar; h-7 matches the text-lg h2 line box it stands in for.
function AllocationChartSkeleton() {
  return (
    <div className="bg-white rounded-lg shadow-lg p-4 md:p-6 h-full flex flex-col">
      <div className="h-7 w-40 mb-4 animate-pulse rounded bg-slate-100" />
      <div className="flex-1 flex flex-col items-center justify-center gap-4">
        <div className="w-full h-32 flex items-center justify-center">
          <div className="h-28 w-28 animate-pulse rounded-full bg-slate-100" />
        </div>
        <div className="w-full max-h-24 space-y-1">
          <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-2/3 animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    </div>
  );
}

/** The impl's card around a text that takes the place of the chart. */
function AllocationCard({ groupBy, children }: { groupBy: "set" | "product_type"; children: ReactNode }) {
  return (
    <div className="bg-white rounded-lg shadow-lg p-4 md:p-6 h-full flex flex-col">
      <h2 className="text-lg font-semibold text-slate-900 mb-4">
        {`Allocation by ${groupBy === "set" ? "Set" : "Product Type"}`}
      </h2>
      <div className="flex-1 flex items-center justify-center text-slate-500">{children}</div>
    </div>
  );
}

export default function AllocationChart({
  holdings,
  view,
  groupBy = "set",
}: AllocationChartProps) {
  // Answer the empty case here rather than inside the lazy impl: a brand
  // new portfolio would otherwise download the ~109 KB Recharts chunk and show
  // a skeleton purely to render this line of text. Kept byte-identical to the
  // impl's own empty state so the two paths look the same.
  if (holdings.length === 0) {
    return <AllocationCard groupBy={groupBy}>No holdings to display</AllocationCard>;
  }

  return (
    <LazyChart
      heightClassName="h-full min-h-32"
      placeholder={<AllocationChartSkeleton />}
      frame={(message) => <AllocationCard groupBy={groupBy}>{message}</AllocationCard>}
    >
      {({ AllocationChartImpl }) => <AllocationChartImpl holdings={holdings} view={view} groupBy={groupBy} />}
    </LazyChart>
  );
}
