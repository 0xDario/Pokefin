import CardRinkPromo from "../components/CardRinkPromo";
import Price from "../components/Price";
import { ExchangeRateNote } from "../components/ProductPrices/controls/CurrencySelector";
import StickyHeaderTable from "../components/StickyHeaderTable";
import { getCachedSetAnalytics } from "../lib/serverMarketData";
import { formatDateOnly } from "../lib/format";

const STAT_TOOLTIPS = {
  rank: "Rank based on composite Invest Score (higher is better).",
  release: "Release date for the set.",
  days_since: "Days since release date (UTC).",
  products: "Number of products with data in the set.",
  avg30: "Average 30-day return across products.",
  avg90: "Average 90-day return across products.",
  avg365: "Average 365-day return across products.",
  median30: "Median 30-day return across products.",
  median90: "Median 90-day return across products.",
  median365: "Median 365-day return across products.",
  consistency90: "Percent of products with positive 90-day return.",
  consistency365: "Percent of products with positive 365-day return.",
  volatility90: "Standard deviation of daily percent changes over the last 90 days (daily, not annualised). Market View and product pages show an annualised 30-day figure, about 19 times larger for the same price swings.",
  maxDrawdown365: "Worst peak-to-trough drop over the last 365 days.",
  trend90: "Normalized linear-regression trend over 90-day prices.",
  trend365: "Normalized linear-regression trend over 365-day prices.",
  pricePerDay: "Average current price divided by days since release.",
  momentum: "Weighted return score using 90D, 30D, and 1Y returns.",
  investScore:
    "Composite z-score with penalties for volatility and drawdown.",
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
      className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-slate-300 text-[10px] font-semibold text-slate-500"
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
  { label: "Trend 90D", key: "trend90" },
  { label: "Trend 1Y", key: "trend365" },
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

function ReturnCell({
  value,
  signed = true,
}: {
  value: number | null;
  signed?: boolean;
}) {
  if (value === null || Number.isNaN(value)) {
    return <span className="text-slate-500">--</span>;
  }
  const sign = signed && value > 0 ? "+" : "";
  const colorClass = !signed
    ? "text-slate-700"
    : value > 0
    ? "text-[var(--pf-gain-text)]"
    : value < 0
    ? "text-[var(--pf-loss-text)]"
    : "text-slate-500";
  return (
    <span className={`font-semibold tabular-nums ${colorClass}`}>
      {sign}
      {value.toFixed(2)}%
    </span>
  );
}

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
  const stats = await getCachedSetAnalytics();
  // Unranked sets — no product in them has a current price — are excluded
  // rather than sliced around. They sort last, so they only reach this list
  // when fewer than ten sets are scored, which is exactly when a "top sets"
  // table quietly filling up with unpriced ones would mislead most.
  const topRanked = stats.filter((set) => set.rank !== null).slice(0, 10);

  return (
    <main className="p-3 md:p-6">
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
          <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Top Sets by Composite Score
              </h2>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Top 10
              </span>
            </div>
            <StickyHeaderTable label="Top Sets by Composite Score">
              <table className="min-w-[960px] w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold">
                      <StatHeader label="Rank" tooltip={STAT_TOOLTIPS.rank} />
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold">Set</th>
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
                    <tr key={`top-${set.key}`} className="border-t border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-3 text-slate-500 tabular-nums">{set.rank ?? "--"}</td>
                      <td className="px-3 py-3">
                        <div className="text-sm font-semibold text-slate-900">{set.name}</div>
                        <div className="text-xs text-slate-500">
                          {set.generation} · <span className="font-mono">{set.code}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateOnly(set.releaseDate)}
                      </td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums">{set.productCount}</td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.avg90} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.avg365} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.consistency90} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.volatility90} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ScoreCell value={set.investScore} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </StickyHeaderTable>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div className="border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-semibold text-slate-900">All Set Metrics</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Returns and trends use USD price history. Composite score is z-score weighted with drawdown and volatility penalties.
              </p>
            </div>
            <StickyHeaderTable label="All Set Metrics">
              <table className="min-w-[1680px] w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold"><StatHeader label="Rank" tooltip={STAT_TOOLTIPS.rank} /></th>
                    <th className="px-3 py-2.5 text-left font-semibold">Set</th>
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
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Trend 90D" tooltip={STAT_TOOLTIPS.trend90} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Trend 1Y" tooltip={STAT_TOOLTIPS.trend365} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Price/Day" tooltip={STAT_TOOLTIPS.pricePerDay} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Momentum" tooltip={STAT_TOOLTIPS.momentum} /></th>
                    <th className="px-3 py-2.5 text-right font-semibold"><StatHeader label="Invest Score" tooltip={STAT_TOOLTIPS.investScore} /></th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map((set) => (
                    <tr key={set.key} className="border-t border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-3 text-slate-500 tabular-nums">{set.rank ?? "--"}</td>
                      <td className="px-3 py-3">
                        <div className="text-sm font-semibold text-slate-900">{set.name}</div>
                        <div className="text-xs text-slate-500">
                          {set.generation} · <span className="font-mono">{set.code}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-500 whitespace-nowrap">{formatDateOnly(set.releaseDate)}</td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums">{set.daysSinceRelease ?? "--"}</td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums">{set.productCount}</td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.avg30} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.avg90} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.avg365} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.median30} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.median90} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.median365} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.consistency90} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.consistency365} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.volatility90} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.maxDrawdown365} signed={false} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.trend90} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.trend365} /></td>
                      <td className="px-3 py-3 text-right text-slate-700 tabular-nums"><Price usd={set.pricePerDay} /></td>
                      <td className="px-3 py-3 text-right"><ReturnCell value={set.momentumScore} /></td>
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
