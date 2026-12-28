"use client";

import { useState } from "react";
import { formatDateOnly, formatInteger, formatMoney, formatSignedPercent } from "../../../lib/format";
import { calculateHoldingPerformance, holdingNameParts, purchaseName } from "../../../lib/portfolio";
import { paidPrice, type MoneyView } from "../../../lib/purchaseCurrency";
import IntentLink from "../../IntentLink";
import { gainColor } from "../shared/gainColor";
import ProductThumb from "../shared/ProductThumb";
import type { HoldingWithProduct } from "../types";

interface HoldingCardProps {
  holding: HoldingWithProduct;
  view: MoneyView;
  onEdit: (holding: HoldingWithProduct) => void;
  onDelete: (holding: HoldingWithProduct) => void;
}

export default function HoldingCard({ holding, view, onEdit, onDelete }: HoldingCardProps) {
  const performance = calculateHoldingPerformance(holding, view);
  const paid = paidPrice(holding);

  const product = holding.products;
  const { title, detail } = holdingNameParts(holding);
  // A product can be here several times, so its name alone does not say which purchase.
  const purchase = purchaseName(holding);

  // Products the site no longer follows have no page.
  const pageHref = product?.active ? `/product/${holding.product_id}` : null;
  const picture = <ProductThumb imageUrl={product?.image_url} className="h-16 w-16 md:h-20 md:w-20" />;
  const name = (
    <>
      {/* Never cut off: the variant, at the end, is what tells two products apart. */}
      <h3 className="font-semibold text-slate-900 group-hover/link:text-[var(--pf-pokeball)]">{title}</h3>
      <p className="text-sm text-slate-600">{detail}</p>
    </>
  );

  return (
    // The id is for PortfolioDashboard, which gives the focus to the buttons of a card.
    <div
      id={`holding-${holding.id}`}
      className="@container flex flex-col bg-white rounded-lg shadow border border-slate-200 overflow-hidden print:break-inside-avoid"
    >
      {/* On a phone the details go below the picture, over the full width: next
          to it there is no room for a large amount. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 p-4 @sm:grid-rows-[auto_1fr]">
        <div className="@sm:row-span-2">
          {pageHref ? (
            // The name beside it is the same link, so this one is only for the pointer.
            <IntentLink href={pageHref} tabIndex={-1} aria-hidden="true" className="block">
              {picture}
            </IntentLink>
          ) : (
            picture
          )}
        </div>

        {pageHref ? (
          <IntentLink
            href={pageHref}
            className="group/link rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pf-pokeblue)]"
          >
            {name}
          </IntentLink>
        ) : (
          <div>{name}</div>
        )}

        {/* Actions: 32 px targets, 8 px apart, so Delete is hard to hit by
            accident; named for screen readers (title alone is not shown on
            touch or keyboard focus). */}
        <div className="flex flex-col gap-2 @sm:row-span-2 print:hidden">
          <button
            type="button"
            onClick={() => onEdit(holding)}
            className="rounded p-2 text-slate-500 hover:bg-blue-50 hover:text-[var(--pf-pokeblue)]"
            title="Edit"
            aria-label={`Edit ${purchase}`}
          >
            <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => onDelete(holding)}
            className="rounded p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-700"
            title="Delete"
            aria-label={`Delete ${purchase}`}
          >
            <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>

        <div className="col-span-3 @sm:col-span-1 @sm:col-start-2">
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
            <span>
              Qty: <span className="font-medium text-slate-900">{formatInteger(holding.quantity)}</span>
            </span>
            <span>
              Paid:{" "}
              <span translate="no" className="font-medium text-slate-900">
                {formatMoney(performance.purchase_price, view.currency)}
              </span>{" "}
              each
              {/* The amount on the receipt, when the page is in the other currency. */}
              {paid.currency !== view.currency && paid.amount > 0 && (
                <span translate="no">{` (${formatMoney(paid.amount, paid.currency)})`}</span>
              )}
            </span>
            <span>
              Bought:{" "}
              <span className="whitespace-nowrap font-medium text-slate-900">
                {formatDateOnly(holding.purchase_date)}
              </span>
            </span>
          </div>
          {holding.notes && <HoldingNote text={holding.notes} />}
        </div>
      </div>

      {/* Performance Bar */}
      {/* A card narrower than about 20rem has no room for two large amounts
          side by side: each gets its own line, with its label. And because
          the text size of a phone does not change the card's width, whatever
          does not fit wraps. */}
      <div className="@container mt-auto px-4 py-3 bg-slate-50 border-t border-slate-200">
        <div className="flex flex-col gap-x-4 gap-y-1 @2xs:flex-row @2xs:flex-wrap @2xs:justify-between">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 @2xs:block">
            <p className="text-xs text-slate-500">Market Value</p>
            <p translate={product?.price_unavailable ? undefined : "no"} className="ml-auto font-semibold text-slate-900">
              {product?.price_unavailable ? "Price not loaded" : formatMoney(performance.current_value, view.currency)}
            </p>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 @2xs:ml-auto @2xs:block @2xs:text-right">
            <p className="text-xs text-slate-500">Gain/Loss</p>
            <p translate="no" className={`ml-auto text-right font-semibold ${gainColor(performance.gain_loss)}`}>
              <span>{formatMoney(performance.gain_loss, view.currency, { signed: true })}</span>{" "}
              {performance.gain_loss_percent !== null && (
                <span className="whitespace-nowrap text-xs">
                  {`(${formatSignedPercent(performance.gain_loss_percent)})`}
                </span>
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Longer notes start folded, so that one of them does not push the other holdings away. */
const FOLD_FROM_LENGTH = 120;
const FOLD_FROM_LINES = 3;

function HoldingNote({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const isLong = text.length > FOLD_FROM_LENGTH || text.split("\n").length > FOLD_FROM_LINES;
  return (
    <div className="mt-2 text-sm text-slate-600">
      <p className={`whitespace-pre-line break-words ${isLong && !isOpen ? "line-clamp-2 print:line-clamp-none" : ""}`}>
        {text}
      </p>
      {isLong && (
        <button
          type="button"
          onClick={() => setIsOpen((open) => !open)}
          aria-expanded={isOpen}
          className="min-h-6 text-left font-medium text-[var(--pf-pokeblue-strong)] hover:underline print:hidden"
        >
          {isOpen ? "Show less" : "Show the whole note"}
        </button>
      )}
    </div>
  );
}
