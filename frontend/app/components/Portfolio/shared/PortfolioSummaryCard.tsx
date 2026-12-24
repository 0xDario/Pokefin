"use client";

import { formatDateOnly, formatMoney, type FormatMoneyOptions } from "../../../lib/format";
import type { PortfolioSummary } from "../types";

interface PortfolioSummaryCardProps {
  summary: PortfolioSummary;
}

/**
 * One figure. In a card narrower than 28rem (a phone) the label and the figure
 * share a line that is as wide as the card, or take two when even that is too
 * narrow, so a large amount is never cut off.
 */
function SummaryTile({
  label,
  value,
  note,
  color = "text-slate-900",
}: {
  label: string;
  value: string;
  note?: string;
  color?: string;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-lg bg-slate-50 p-3 @md:block">
      <p className="text-xs uppercase tracking-wider text-slate-500 @md:mb-1">{label}</p>
      <div className="ml-auto text-right @md:text-left">
        <p className={`text-xl font-bold ${color}`}>{value}</p>
        {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      </div>
    </div>
  );
}

export default function PortfolioSummaryCard({ summary }: PortfolioSummaryCardProps) {
  const money = (value: number | null, options?: FormatMoneyOptions) =>
    formatMoney(value, summary.currency, options);

  const formatPercent = (value: number | null) => {
    if (value === null) return "--";
    const sign = value >= 0 ? "+" : "";
    return `${sign}${value.toFixed(2)}%`;
  };

  const isPositive =
    summary.total_gain_loss !== null && summary.total_gain_loss >= 0;
  const returnColor = (value: number | null) => {
    if (value === null) return "text-slate-500";
    return isPositive ? "text-[var(--pf-gain-text)]" : "text-[var(--pf-loss-text)]";
  };

  return (
    <div className="@container bg-white rounded-lg shadow-lg p-4 md:p-6 h-full">
      <h2 className="text-lg font-semibold text-slate-900 mb-4">
        Portfolio Summary
      </h2>

      <div className="grid grid-cols-1 gap-2 @md:grid-cols-2 @md:gap-4 @min-[52rem]:grid-cols-4">
        <SummaryTile
          label="Total Value"
          value={money(summary.total_current_value)}
          // The valuation covers only part of the portfolio, so it says so
          // rather than passing a partial sum off as the total.
          note={
            summary.unpriced_holdings_count > 0
              ? `${summary.holdings_count - summary.unpriced_holdings_count} of ${summary.holdings_count} priced`
              : undefined
          }
        />
        {/* The priced subset, not every holding: Total Value, Unrealized G/L
            and ROI beside it are all scoped that way, and mixing the two
            made the four tiles impossible to reconcile — value minus a
            larger basis does not equal the G/L shown next to it. */}
        <SummaryTile
          label="Cost Basis"
          value={money(
            summary.unpriced_holdings_count > 0
              ? summary.priced_cost_basis
              : summary.total_cost_basis
          )}
          note={
            summary.unpriced_holdings_count > 0
              ? `of ${money(summary.total_cost_basis)} total`
              : undefined
          }
        />
        <SummaryTile
          label="Unrealized G/L"
          value={money(summary.total_gain_loss, { signed: true })}
          color={returnColor(summary.total_gain_loss)}
        />
        <SummaryTile
          label="ROI"
          value={formatPercent(summary.total_gain_loss_percent)}
          color={returnColor(summary.total_gain_loss_percent)}
        />
      </div>

      {/* Additional stats */}
      <div className="mt-4 pt-4 border-t border-slate-200 flex items-center justify-between text-sm text-slate-600">
        <span>
          {summary.holdings_count} holding{summary.holdings_count !== 1 ? "s" : ""}
        </span>
        <span>
          {summary.unique_products_count} unique product{summary.unique_products_count !== 1 ? "s" : ""}
        </span>
      </div>
      {summary.converted_costs && (
        <p className="mt-2 text-xs text-slate-500">{describeConversion(summary.converted_costs)}</p>
      )}
    </div>
  );
}

function describeConversion({
  paid_in,
  earliest_rate_date,
  at_latest_rate,
}: NonNullable<PortfolioSummary["converted_costs"]>): string {
  if (at_latest_rate) {
    return `Past exchange rates could not be loaded, so what you paid in ${paid_in} is converted at today's rate for now.`;
  }
  const text = `What you paid in ${paid_in} is converted at the exchange rate of the purchase date.`;
  if (!earliest_rate_date) return text;
  const date = formatDateOnly(earliest_rate_date);
  return `${text} Our rates start on ${date}, so earlier purchases use the rate of that day.`;
}
