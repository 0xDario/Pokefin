"use client";

import { useId, useRef, useState } from "react";
import { marketProductName } from "../../../../compare/marketProducts";
import { useCurrency } from "../../../../context/CurrencyContext";
import type { Currency } from "../../../../lib/currency";
import { formatDateOnly, formatInteger, formatMoney } from "../../../../lib/format";
import { isNoteCut, isUnitUnclear, type RowEdit } from "../../../../lib/importRows";
import { holdingName } from "../../../../lib/portfolio";
import ProductSearchSelect from "../../shared/ProductSearchSelect";
import ProductThumb from "../../shared/ProductThumb";
import type { ProductSearchResult } from "../../types";
import { dateLimits, priceText } from "../holdingForm";
import { scrollInstead } from "../../../ui/scrollInstead";
import type { PreviewRow } from "./useImportPreview";

const FIELD =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-transparent focus:ring-2 focus:ring-[var(--pf-pokeblue)]";
const LABEL = "mb-1 block text-sm font-medium text-slate-700";
const LINK =
  "min-h-6 rounded text-sm font-medium text-[var(--pf-pokeblue)] underline underline-offset-2 hover:no-underline";

/** "Paradox Rift Elite Trainer Box (Roaring Moon)", as everywhere on the site. */
export const productName = (product: ProductSearchResult) => marketProductName({ ...product, sku: null });

export const nameInFile = ({ set, productName: name }: { set: string; productName: string }) =>
  !set || name.toLowerCase().includes(set.toLowerCase()) ? name || "No name" : `${set} - ${name}`;

const Picture = ({ product }: { product: ProductSearchResult }) => (
  <ProductThumb imageUrl={product.image_url} className="h-10 w-10" />
);

/** What the visitor should know before ticking the row. */
function remarks({ item, edit, values, problems, inPortfolio, otherProduct, held, outcome, canTick }: PreviewRow): string[] {
  const list = [...problems];
  if (values.product && item.unitDoubt && isUnitUnclear(item, edit)) {
    list.push(`${item.unitDoubt} Tick the row if it is right as it is.`);
  }
  if (outcome?.status === "failed") list.push(`Not imported: ${outcome.reason}`);
  if (inPortfolio === "same") list.push("Already in your portfolio. Tick it to add it a second time.");
  if (inPortfolio === "changed" || inPortfolio === "otherDate") {
    const what =
      inPortfolio === "otherDate" ? " is in your portfolio already with another purchase date"
      : `${values.isToday ? "" : ", bought on the same day,"} is in your portfolio already with another quantity or cost`;
    list.push(
      canTick
        ? `This product${what}. Tick this row to add it as well, or change the holding in your portfolio instead.`
        : "It seems to be in your portfolio already. In that case, leave this row as it is."
    );
  }
  if (otherProduct !== null) {
    list.push(
      `You already have ${formatInteger(otherProduct.quantity)} × ${holdingName(otherProduct)}, bought on the same day at the same cost. Tick this row only if it is another purchase.`
    );
  }
  if (held !== null) {
    list.push(`You already have ${formatInteger(held)} of these in your portfolio. Add this row only if it is another purchase.`);
  }
  if (values.isCostFilled) {
    list.push(`The file has no cost for it, so it gets ${values.cost === 0 ? "0" : "today's market price"}.`);
  }
  if (values.isToday) list.push("The file has no date, so it gets today's.");
  if (isNoteCut(item)) list.push("The note is too long, so its end will be cut off.");
  return list;
}

interface ImportRowProps {
  row: PreviewRow;
  currency: Currency;
  /** False when the prices of all products are missing, because they did not load. */
  hasPrices: boolean;
  onTick: (isTicked: boolean) => void;
  onEdit: (change: RowEdit) => void;
}

export default function ImportRow({ row, currency, hasPrices, onTick, onEdit }: ImportRowProps) {
  const { formatPrice } = useCurrency();
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const checkboxRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const { item, edit, values, isSaved, canTick, isTicked, isLocked } = row;
  const { product } = values;
  const fileName = nameInFile(item);
  const quantity = values.quantity === null ? null : formatInteger(values.quantity);
  const cost = values.cost === null ? null : formatMoney(values.cost, currency);

  /** The detail above the fields says what is wrong. */
  const invalid = (value: unknown) => value === null && { "aria-invalid": true, "aria-describedby": `${id}-detail` };

  const choose = (chosen: ProductSearchResult) => {
    onEdit({ product: chosen });
    // What the row still asks for is in the fields.
    if (item.unitDoubt) setIsOpen(true);
    // The button that was pressed is gone now.
    requestAnimationFrame(() => {
      if (item.unitDoubt) return quantityRef.current?.focus();
      const checkbox = checkboxRef.current;
      (checkbox && !checkbox.disabled ? checkbox : changeRef.current)?.focus();
    });
  };

  return (
    <li className={`rounded-lg border p-3 ${isTicked ? "border-[var(--pf-pokeblue)] bg-blue-50" : "border-slate-200"}`}>
      <div className="flex items-start gap-3">
        {isSaved ? (
          <span className="mt-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-medium text-emerald-800">Imported</span>
        ) : (
          <input
            ref={checkboxRef}
            id={`${id}-tick`}
            type="checkbox"
            checked={isTicked}
            disabled={!canTick}
            onChange={(event) => onTick(event.target.checked)}
            aria-describedby={`${id}-detail`}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--pf-pokeblue)]"
          />
        )}
        <label htmlFor={`${id}-tick`} className={`flex min-w-0 flex-1 items-start gap-3 ${canTick ? "cursor-pointer" : ""}`}>
          {product && <Picture product={product} />}
          <span className="min-w-0 break-words text-sm font-medium text-slate-900">
            {product ? productName(product) : fileName}
          </span>
        </label>
      </div>

      <div id={`${id}-detail`} className="mt-2 space-y-1 text-sm text-slate-600">
        {product && productName(product) !== fileName && <p className="break-words text-xs">In the file: {fileName}</p>}
        <p>
          {`${quantity && cost ? `${quantity} × ${cost}` : `Quantity ${quantity ?? "missing"}, cost ${cost ?? "missing"}`}${
            values.date === null ? "" : `, bought ${formatDateOnly(values.date)}`
          }`}
        </p>
        {!product && item.matchReason && <p className="font-medium text-amber-800">{item.matchReason}</p>}
        {remarks(row).map((remark) => (
          <p key={remark} className="font-medium text-amber-800">
            {remark}
          </p>
        ))}
      </div>

      {!product && !isOpen && item.suggestions.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-slate-600">{item.match === "doubtful" ? "Is it one of these?" : "The closest we track:"}</p>
          <ul className="mt-1 space-y-1">
            {item.suggestions.map((suggestion) => (
              <li key={suggestion.id}>
                <button
                  type="button"
                  onClick={() => choose(suggestion)}
                  className="flex w-full items-center gap-3 rounded-lg border border-slate-300 bg-white p-2 text-left text-sm hover:bg-slate-50"
                >
                  <Picture product={suggestion} />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="sr-only">Use </span>
                    {productName(suggestion)}
                    <span className="block text-xs text-slate-600">
                      {formatPrice(suggestion.usd_price, { missing: hasPrices ? "No price available" : "Price not loaded" })}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isLocked && (
        <button
          ref={changeRef}
          type="button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
          className={`mt-2 ${LINK}`}
        >
          <span>{isOpen ? "Close" : product ? "Change" : "Search for the product"}</span>
          <span className="sr-only"> ({fileName}, row {item.line})</span>
        </button>
      )}

      {isOpen && !isLocked && (
        <div className="mt-2 space-y-3 border-t border-slate-200 pt-3">
          <div>
            <label id={`${id}-product-label`} htmlFor={`${id}-product`} className={LABEL}>
              Product
            </label>
            <ProductSearchSelect
              selectedProduct={product}
              onSelect={(chosen) => onEdit({ product: chosen })}
              inputId={`${id}-product`}
              labelId={`${id}-product-label`}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${id}-quantity`} className={LABEL}>
                Quantity
              </label>
              <input
                ref={quantityRef}
                id={`${id}-quantity`}
                type="number"
                min="1"
                step="1"
                value={edit?.quantity ?? values.quantity ?? ""}
                onChange={(event) => onEdit({ quantity: event.target.value })}
                onWheel={scrollInstead}
                {...invalid(values.quantity)}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor={`${id}-cost`} className={LABEL}>
                {`Cost Each (${currency})`}
              </label>
              <input
                id={`${id}-cost`}
                // Not a number field, see lib/typedAmount.ts.
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={edit?.cost ?? (values.cost === null ? "" : priceText(values.cost))}
                onChange={(event) => onEdit({ cost: event.target.value })}
                {...invalid(values.cost)}
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor={`${id}-date`} className={LABEL}>
                Purchase Date
              </label>
              <input
                id={`${id}-date`}
                type="date"
                {...dateLimits()}
                value={edit?.date ?? values.date ?? ""}
                onChange={(event) => onEdit({ date: event.target.value })}
                {...invalid(values.date)}
                className={FIELD}
              />
            </div>
          </div>
        </div>
      )}
    </li>
  );
}
