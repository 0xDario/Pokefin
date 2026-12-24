"use client";

import { useCurrency } from "../../../context/CurrencyContext";
import { calculateHoldingPerformance } from "../../../lib/portfolio";
import type { HoldingWithProduct } from "../types";

interface HoldingCardProps {
  holding: HoldingWithProduct;
  onEdit: (holding: HoldingWithProduct) => void;
  onDelete: (holdingId: number) => void;
}

export default function HoldingCard({
  holding,
  onEdit,
  onDelete,
}: HoldingCardProps) {
  const performance = calculateHoldingPerformance(holding);
  const isPositive =
    performance.gain_loss !== null && performance.gain_loss >= 0;

  const { formatPrice } = useCurrency();

  const formatPercent = (value: number | null) => {
    if (value === null) return "--";
    const sign = value >= 0 ? "+" : "";
    return `${sign}${value.toFixed(2)}%`;
  };

  const product = holding.products;
  const setName = product?.sets?.name || "Unknown Set";
  const productType = product?.product_types?.label || product?.product_types?.name || "";
  const variant = product?.variant ? ` (${product.variant})` : "";
  const holdingName = `${setName}${productType ? ` ${productType}` : ""}${variant}`;

  return (
    <div className="bg-white rounded-lg shadow border border-slate-200 overflow-hidden">
      <div className="flex items-start gap-3 p-4">
        {/* Product Image */}
        {product?.image_url ? (
          <img
            src={product.image_url}
            alt={`${setName} ${productType}`}
            className="w-16 h-16 md:w-20 md:h-20 object-cover rounded-lg flex-shrink-0"
          />
        ) : (
          <div className="w-16 h-16 md:w-20 md:h-20 bg-slate-200 rounded-lg flex-shrink-0 flex items-center justify-center">
            <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
        )}

        {/* Product Info */}
        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-slate-900 truncate">
            {setName}
          </h3>
          <p className="text-sm text-slate-600 truncate">
            {productType}{variant}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="text-slate-600">
              Qty: <span className="font-medium text-slate-900">{holding.quantity}</span>
            </span>
            <span className="text-slate-600">
              Avg: <span className="font-medium text-slate-900">{formatPrice(holding.purchase_price_usd)}</span>
            </span>
          </div>
        </div>

        {/* Actions: 32 px targets, 8 px apart, so Delete is hard to hit by
            accident; named for screen readers (title alone is not shown on
            touch or keyboard focus). */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onEdit(holding)}
            className="rounded p-2 text-slate-500 hover:bg-blue-50 hover:text-[var(--pf-pokeblue)]"
            title="Edit"
            aria-label={`Edit ${holdingName}`}
          >
            <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => onDelete(holding.id)}
            className="rounded p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-700"
            title="Delete"
            aria-label={`Delete ${holdingName}`}
          >
            <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      </div>

      {/* Performance Bar */}
      {/* A card narrower than about 20rem has no room for two large amounts
          side by side: each gets its own line, with its label. */}
      <div className="@container px-4 py-3 bg-slate-50 border-t border-slate-200">
        <div className="flex flex-col gap-1 @2xs:flex-row @2xs:justify-between @2xs:gap-4">
          <div className="flex items-baseline justify-between gap-3 @2xs:block">
            <p className="text-xs text-slate-500">Market Value</p>
            <p className="font-semibold text-slate-900">
              {formatPrice(performance.current_value)}
            </p>
          </div>
          <div className="flex items-baseline justify-between gap-3 @2xs:block @2xs:text-right">
            <p className="text-xs text-slate-500">Gain/Loss</p>
            <p className={`text-right font-semibold ${
              performance.gain_loss === null
                ? "text-slate-500"
                : isPositive
                  ? "text-[var(--pf-gain-text)]"
                  : "text-[var(--pf-loss-text)]"
            }`}>
              {formatPrice(performance.gain_loss, { signed: true })}{" "}
              {performance.gain_loss_percent !== null && (
                <span className="whitespace-nowrap text-xs">
                  {`(${formatPercent(performance.gain_loss_percent)})`}
                </span>
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
