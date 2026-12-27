"use client";

import {
  formatDateOnly,
  formatInteger,
  formatMoney,
  formatSignedPercent,
  type FormatMoneyOptions,
} from "../../../lib/format";
import { gainColor } from "./gainColor";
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
        <p translate="no" className={`text-xl font-bold ${color}`}>{value}</p>
        {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      </div>
    </div>
  );
}

export default function PortfolioSummaryCard({ summary }: PortfolioSummaryCardProps) {
  const money = (value: number | null, options?: FormatMoneyOptions) =>
    formatMoney(value, summary.currency, options);

  const roi = summary.total_gain_loss_percent;
  const priced = summary.holdings_count - summary.unpriced_holdings_count;
  // Without any price there is no value to set a part of the cost against.
  const isPartial = summary.unpriced_holdings_count > 0 && priced > 0;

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
            priced === 0 && summary.unavailable_prices_count > 0
              ? "Prices not loaded"
              : summary.unpriced_holdings_count > 0
                ? `${formatInteger(priced)} of ${formatInteger(summary.holdings_count)} priced`
                : undefined
          }
        />
        {/* The priced subset, not every holding: Total Value, Unrealized G/L
            and ROI beside it are all scoped that way, and mixing the two
            made the four tiles impossible to reconcile — value minus a
            larger basis does not equal the G/L shown next to it. */}
        <SummaryTile
          label="Cost Basis"
          value={money(isPartial ? summary.priced_cost_basis : summary.total_cost_basis)}
          note={isPartial ? `of ${money(summary.total_cost_basis)} total` : undefined}
        />
        <SummaryTile
          label="Unrealized G/L"
          value={money(summary.total_gain_loss, { signed: true })}
          color={gainColor(summary.total_gain_loss)}
        />
        <SummaryTile
          label="ROI"
          value={roi === null ? "--" : formatSignedPercent(roi)}
          color={gainColor(roi)}
        />
      </div>

      {/* Additional stats */}
      <div className="mt-4 pt-4 border-t border-slate-200 flex items-center justify-between text-sm text-slate-600">
        <span>{`${formatInteger(summary.holdings_count)} ${summary.holdings_count === 1 ? "holding" : "holdings"}`}</span>
        <span>
          {`${formatInteger(summary.unique_products_count)} unique ${summary.unique_products_count === 1 ? "product" : "products"}`}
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
