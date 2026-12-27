import CardRinkPromo from "../components/CardRinkPromo";
import Price from "../components/Price";
import SignedPercent from "../components/SignedPercent";
import { ExchangeRateNote } from "../components/ProductPrices/controls/CurrencySelector";
import StickyHeaderTable from "../components/StickyHeaderTable";
import {
  getCachedMarketProductSummaries,
  getCachedSetAnalytics,
  getCachedVolumeMetrics,
} from "../lib/serverMarketData";
import {
  MIN_PRICED_PRODUCTS,
  MIN_UNITS_SOLD_30D,
  buildSetDepths,
  setDepthOf,
  type SetDepth,
} from "./setDepth";
import { formatDateOnly } from "../lib/format";
import { isUpcomingRelease } from "../lib/marketMath";
import type { SetAnalyticsRow } from "../lib/marketData";

const STAT_TOOLTIPS = {
  rank: "Rank based on composite Invest Score (higher is better).",
  release: "Release date for the set.",
  days_since: "Days since release date (UTC).",
  products: "Products with a current price, out of all tracked products in the set. The return columns average the priced ones.",
  avg30: "Average 30-day return across products.",
  avg90: "Average 90-day return across products.",
  avg365: "Average 365-day return across products.",
  median30: "Median 30-day return across products.",
  median90: "Median 90-day return across products.",
  median365: "Median 365-day return across products.",
  consistency90: "Percent of products with positive 90-day return.",
  consistency365: "Percent of products with positive 365-day return.",
  volatility90: "Average across products of the standard deviation of daily percent changes over the last 90 days (daily, not annualised). Market View and product pages show an annualised 30-day figure, about 19 times larger for the same price swings.",
  maxDrawdown365: "Average of the products' largest falls from a peak to a later low over the last 365 days.",
  trend90: "Average price change per day over the last 90 days, averaged across products: the slope of a line fitted to a product's daily prices, as a percentage of its average price.",
  trend365: "Average price change per day over the last 365 days, worked out like Trend 90D.",
  pricePerDay: "Average current price divided by days since release, in the currency chosen above.",
  momentum: "Weighted average of the 90D (50%), 30D (30%) and 1Y (20%) returns. A return the set does not have yet is left out, and the others count for more.",
  investScore:
    "How far a set is above or below the average set on returns, consistency and trend, minus penalties for volatility and drawdown. A figure the set does not have yet is left out, and the others count for more.",
};

function InfoIcon({ text }: { text: string }) {
  // Decorative. The same definitions are listed under "What do these columns
  // mean?" below the table, which works on touch and for screen readers; the
  // title stays as a hover hint for mouse users. Not focusable, so it is not
  // a tap target (the old 16 px focusable span failed WCAG 2.5.8).
  return (
    <span
      aria-hidden="true"
      title={text}
      className="inline-flex h-4 w-4 shrink-0 print:hidden cursor-help items-center justify-center rounded-full border border-slate-300 text-[10px] font-semibold text-slate-500"
    >
      i
    </span>
  );
}

function StatHeader({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{label}</span>
      <InfoIcon text={tooltip} />
    </span>
  );
}

const METRIC_DEFINITIONS: ReadonlyArray<{ label: string; key: keyof typeof STAT_TOOLTIPS }> = [
  { label: "Rank", key: "rank" },
  { label: "Release", key: "release" },
  { label: "Days Since", key: "days_since" },
  { label: "Products", key: "products" },
  { label: "Avg 30D", key: "avg30" },
  { label: "Avg 90D", key: "avg90" },
  { label: "Avg 1Y", key: "avg365" },
  { label: "Med 30D", key: "median30" },
  { label: "Med 90D", key: "median90" },
  { label: "Med 1Y", key: "median365" },
  { label: "Consistency 90D", key: "consistency90" },
  { label: "Consistency 1Y", key: "consistency365" },
  { label: "Volatility 90D (daily)", key: "volatility90" },
  { label: "Max Drawdown 1Y", key: "maxDrawdown365" },
  { label: "Trend 90D (per day)", key: "trend90" },
  { label: "Trend 1Y (per day)", key: "trend365" },
  { label: "Price/Day", key: "pricePerDay" },
  { label: "Momentum", key: "momentum" },
  { label: "Invest Score", key: "investScore" },
];

function MetricDefinitions() {
  return (
    <details className="border-t border-slate-200 px-4 py-3 text-sm">
      <summary className="cursor-pointer py-1 font-semibold text-slate-700 hover:text-slate-900">
        What do these columns mean?
      </summary>
      <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {METRIC_DEFINITIONS.map(({ label, key }) => (
          <div key={key}>
            <dt className="font-semibold text-slate-900">{label}</dt>
            <dd className="text-slate-600">{STAT_TOOLTIPS[key]}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** A size, not a gain or a loss: no sign and no gain or loss colour. */
function PercentCell({ value }: { value: number | null }) {
  if (value === null || Number.isNaN(value)) {
    return <span className="text-slate-500">--</span>;
  }
  return <span translate="no" className="font-semibold tabular-nums text-slate-700">{`${value.toFixed(2)}%`}</span>;
}

/** The set's name, and why its figures deserve less trust. */
function SetCell({ set, depth }: { set: SetAnalyticsRow; depth?: SetDepth }) {
  return (
    <>
      <div className="text-sm font-semibold text-slate-900">{set.name}</div>
      <div className="text-xs text-slate-500">
        {set.generation} · <span className="font-mono">{set.code}</span>
      </div>
      {depth?.thinReason && (
        <div className="mt-1 text-xs text-amber-800">
          <span className="mr-1 inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ring-amber-200">
            Thin data
          </span>
          {depth.thinReason}
        </div>
      )}
    </>
  );
}

/** "2 of 4": the products behind the averages, out of those tracked. */
function ProductsCell({ set, depth }: { set: SetAnalyticsRow; depth?: SetDepth }) {
  return <>{depth ? `${depth.priced} of ${depth.tracked}` : set.productCount}</>;
}

// The set stays beside its numbers while a table scrolls sideways. On a phone
// it takes less than half of the width, so that there is room for them.
const SET_COLUMN = "sticky left-0 w-36 min-w-36 max-w-36 md:w-56 md:min-w-56 md:max-w-56";

function ScoreCell({ value }: { value: number | null }) {
  if (value === null || Number.isNaN(value)) {
    return <span className="text-slate-500">--</span>;
  }
  const tone =
    value >= 1
      ? "text-[var(--pf-gain-text)]"
      : value <= -1
      ? "text-[var(--pf-loss-text)]"
      : "text-slate-900";
  return (
    <span className={`font-bold tabular-nums ${tone}`}>{value.toFixed(2)}</span>
  );
}

export default async function StatsPage() {
  const [stats, products, volume] = await Promise.all([
    getCachedSetAnalytics(),
    // Only for how much data is behind each set; the page works without.
    getCachedMarketProductSummaries().catch(() => []),
    getCachedVolumeMetrics(),
  ]);
  const depths = buildSetDepths(products, volume);
  // Unranked sets — no product in them has a current price — are excluded
  // rather than sliced around. They sort last, so they only reach this list
  // when fewer than ten sets are scored, which is exactly when a "top sets"
  // table quietly filling up with unpriced ones would mislead most.
  // Sets with thin data are left out too: one sale can move their averages by
  // a hundred percent.
  const topRanked = stats
    .filter((set) => set.rank !== null && !setDepthOf(depths, set)?.thinReason)
    .slice(0, 10);

  return (
    <main className="p-3 md:p-6 print:px-0">
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between md:mb-6">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
            Pokéfin Analytics
          </p>
          <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
            Set Analytics
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Deep set analytics derived from price history and release dates.
          </p>
        </div>
        <ExchangeRateNote />
      </div>

      {stats.length === 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Set analytics are temporarily unavailable. Please check back soon.
        </div>
      ) : (
        <div className="space-y-6">
          {topRanked.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
              <div className="border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-900">Top 10 Sets by Invest Score</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Leaves out sets marked “Thin data”: fewer than {MIN_PRICED_PRODUCTS} products with a current
                  price, or fewer than {MIN_UNITS_SOLD_30D} units sold in 30 days. They keep their rank in the table
                  below.
                </p>
              </div>
              <StickyHeaderTable label="Top 10 Sets by Invest Score">
                <table className="min-w-[960px] w-full text-sm">
                  <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-semibold">
                        <StatHeader label="Rank" tooltip={STAT_TOOLTIPS.rank} />
                      </th>
                      <th className={`${SET_COLUMN} z-20 px-3 py-2.5 text-left font-semibold`}>Set</th>
                      <th className="px-3 py-2.5 text-left font-semibold">
                        <StatHeader label="Release" tooltip={STAT_TOOLTIPS.release} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Products" tooltip={STAT_TOOLTIPS.products} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Avg 90D" tooltip={STAT_TOOLTIPS.avg90} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Avg 1Y" tooltip={STAT_TOOLTIPS.avg365} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Consistency 90D" tooltip={STAT_TOOLTIPS.consistency90} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Volatility 90D (daily)" tooltip={STAT_TOOLTIPS.volatility90} />
                      </th>
                      <th className="px-3 py-2.5 text-right font-semibold">
                        <StatHeader label="Invest Score" tooltip={STAT_TOOLTIPS.investScore} />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {topRanked.map((set) => (
                      <tr key={`top-${set.key}`} className="group border-t border-slate-100 hover:bg-slate-50">
                        <td className="px-3 py-3 text-slate-500 tabular-nums">{set.rank ?? "--"}</td>
                        <th scope="row" className={`${SET_COLUMN} z-10 bg-white px-3 py-3 text-left font-normal group-hover:bg-slate-50`}>
                          <SetCell set={set} depth={setDepthOf(depths, set)} />
                        </th>
                        <td className="px-3 py-3 text-xs text-slate-500 whitespace-nowrap">
                          {formatDateOnly(set.releaseDate)}
                        </td>
                        <td className="px-3 py-3 text-right text-slate-700 tabular-nums"><ProductsCell set={set} depth={setDepthOf(depths, set)} /></td>
                        <td className="px-3 py-3 text-right"><SignedPercent value={set.avg90} /></td>
                        <td className="px-3 py-3 text-right"><SignedPercent value={set.avg365} /></td>
                        <td className="px-3 py-3 text-right"><PercentCell value={set.consistency90} /></td>
                        <td className="px-3 py-3 text-right"><PercentCell value={set.volatility90} /></td>
                        <td className="px-3 py-3 text-right"><ScoreCell value={set.investScore} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </StickyHeaderTable>
            </section>
          )}

          <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-900">All Set Metrics</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Returns and trends are measured on US dollar prices, so they are the same in both currencies.
              </p>
            </div>
            <StickyHeaderTable label="All Set Metrics">
              <table className="min-w-[1680px] w-full text-sm [--print-text:0.95cqw]">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold"><StatHeader label="Rank" tooltip={STAT_TOOLTIPS.rank} /></th>
                    <th className={`${SET_COLUMN} z-20 px-3 py-2.5 text-left font-semibold`}>Set</th>
                    <th className="px-3 py-2.5 text-left font-semibold"><StatHeader label="Release" tooltip={STAT_TOOLTIPS.release} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Days Since" tooltip={STAT_TOOLTIPS.days_since} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Products" tooltip={STAT_TOOLTIPS.products} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Avg 30D" tooltip={STAT_TOOLTIPS.avg30} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Avg 90D" tooltip={STAT_TOOLTIPS.avg90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Avg 1Y" tooltip={STAT_TOOLTIPS.avg365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Med 30D" tooltip={STAT_TOOLTIPS.median30} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Med 90D" tooltip={STAT_TOOLTIPS.median90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Med 1Y" tooltip={STAT_TOOLTIPS.median365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Consistency 90D" tooltip={STAT_TOOLTIPS.consistency90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Consistency 1Y" tooltip={STAT_TOOLTIPS.consistency365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Volatility 90D (daily)" tooltip={STAT_TOOLTIPS.volatility90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Max Drawdown 1Y" tooltip={STAT_TOOLTIPS.maxDrawdown365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Trend 90D (per day)" tooltip={STAT_TOOLTIPS.trend90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Trend 1Y (per day)" tooltip={STAT_TOOLTIPS.trend365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Price/Day" tooltip={STAT_TOOLTIPS.pricePerDay} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Momentum" tooltip={STAT_TOOLTIPS.momentum} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Invest Score" tooltip={STAT_TOOLTIPS.investScore} /></th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map((set) => (
                    <tr key={set.key} className="group border-t border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-3 text-slate-500 tabular-nums">{set.rank ?? "--"}</td>
                      <th scope="row" className={`${SET_COLUMN} z-10 bg-white px-3 py-3 text-left font-normal group-hover:bg-slate-50`}>
                        <SetCell set={set} depth={setDepthOf(depths, set)} />
                      </th>
                      <td className="px-3 py-3 text-xs text-slate-500 whitespace-nowrap print:whitespace-normal">{formatDateOnly(set.releaseDate)}</td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums">{isUpcomingRelease(set.releaseDate) ? "--" : set.daysSinceRelease ?? "--"}</td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums"><ProductsCell set={set} depth={setDepthOf(depths, set)} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.avg30} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.avg90} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.avg365} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.median30} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.median90} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.median365} /></td>
                      <td className="px-3 py-3 text-right"><PercentCell value={set.consistency90} /></td>
                      <td className="px-3 py-3 text-right"><PercentCell value={set.consistency365} /></td>
                      <td className="px-3 py-3 text-right"><PercentCell value={set.volatility90} /></td>
                      <td className="px-3 py-3 text-right"><PercentCell value={set.maxDrawdown365} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.trend90} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.trend365} /></td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums"><Price usd={set.pricePerDay} /></td>
                      <td className="px-3 py-3 text-right"><SignedPercent value={set.momentumScore} /></td>
                      <td className="px-3 py-3 text-right"><ScoreCell value={set.investScore} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </StickyHeaderTable>
            <MetricDefinitions />
          </section>
        </div>
      )}

      <CardRinkPromo />
    </main>
  );
}
