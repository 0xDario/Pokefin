"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CURRENCIES } from "../../../../lib/currency";
import { formatInteger } from "../../../../lib/format";
import type { ProcessedImport } from "../../../../lib/import";
import { listOf } from "../../../../lib/importFile";
import ImportRow from "./ImportRow";
import type { ImportPreviewState, PreviewRow } from "./useImportPreview";

const PAGE = 50;
const CURRENCY_NAMES = { USD: "US dollars", CAD: "Canadian dollars" } as const;

const count = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

type Group = "check" | "ready" | "other";

/** By what the file says, so that a row stays where it is while it is being corrected. */
function groupOf({ item }: PreviewRow): Group {
  if (item.match === "other") return "other";
  const isComplete = item.quantity !== null && item.cost !== null && (item.date ?? item.dateReadings ?? !item.dateText);
  return item.match === "sure" && isComplete ? "ready" : "check";
}

/** What the choice for rows without a cost leaves to do. */
function missingCostHint({ missingCost, hasPrices, isRateMissing, unpriced, currency }: ImportPreviewState): string | null {
  if (missingCost === null) return "Or enter what you paid in each row below.";
  if (missingCost === "zero") return null;
  if (!hasPrices) {
    return "Today's prices could not be loaded. To try again, press Back and load the file again. Or enter what you paid in each row below.";
  }
  if (isRateMissing) {
    return `We have no exchange rate right now, so we can't give today's prices in ${currency}. Try again later, or enter what you paid in each row below.`;
  }
  if (unpriced === 0) return null;
  return unpriced === 1
    ? "1 row is still without a cost, because we have no current price for the product. Enter what you paid there."
    : `${formatInteger(unpriced)} rows are still without a cost, because we have no current price for those products. Enter what you paid there.`;
}

interface ImportPreviewProps {
  data: ProcessedImport;
  preview: ImportPreviewState;
  /** The holdings could not be loaded again, so a saved row may not be recognised. */
  outdated: boolean;
}

/** Asks what the file leaves open, and shows what will be saved. */
export default function ImportPreview({ data, preview, outdated }: ImportPreviewProps) {
  const { rows, portfolios, portfoliosOff, dateOrder } = preview;
  const groups: Record<Group, PreviewRow[]> = { check: [], ready: [], other: [] };
  for (const row of rows) groups[groupOf(row)].push(row);
  const saved = rows.filter(({ inPortfolio, isSaved, isTicked }) => inPortfolio !== null && !isSaved && !isTicked).length;
  const unclearDate = data.items.find(({ dateReadings }) => dateReadings !== null)?.dateText;
  const withoutCost = rows.filter(({ item }) => item.isCostMissing && item.match !== "other").length;
  const { cards, otherLanguages, otherGames } = data.leftOut;
  const leftOut = [
    cards > 0 && count(cards, "single card", "single cards"),
    otherLanguages > 0 && count(otherLanguages, "Pokémon product", "Pokémon products") + " in another language",
    otherGames > 0 && count(otherGames, "product of another game", "products of other games"),
  ].filter((text) => text !== false);

  return (
    <div className="space-y-5">
      <div className="space-y-4 rounded-lg bg-slate-50 p-3">
        <Choice
          legend="The costs in this file are in"
          options={CURRENCIES.map((currency) => ({ value: currency, label: `${CURRENCY_NAMES[currency]} (${currency})` }))}
          value={preview.currency}
          onChange={preview.setCurrency}
          disabled={preview.isCurrencyLocked}
        >
          {data.currency?.from === "named"
            ? "The file says so."
            : data.currency?.from === "prices"
              ? `The market prices in the file are in ${CURRENCY_NAMES[data.currency.value]}, so the costs should be too.`
              : "The file does not say, so please check this."}
        </Choice>
        {unclearDate !== undefined && (
          <Choice
            legend={`Dates such as ${unclearDate} start with`}
            options={[
              { value: "mdy" as const, label: "the month" },
              { value: "dmy" as const, label: "the day" },
            ]}
            value={dateOrder}
            onChange={preview.setDateOrder}
          >
            {dateOrder === null && "Rows with such a date can be imported once you choose."}
          </Choice>
        )}
        {withoutCost > 0 && (
          <Choice
            legend={`${count(withoutCost, "row has", "rows have")} no cost, or a cost of 0. Save ${withoutCost === 1 ? "it" : "them"} with`}
            options={[
              { value: "market" as const, label: "today's market price" },
              { value: "zero" as const, label: "a cost of 0" },
            ]}
            value={preview.missingCost}
            onChange={preview.setMissingCost}
          >
            {missingCostHint(preview)}
          </Choice>
        )}
        {portfolios.length > 1 && (
          <fieldset className="text-sm text-slate-700">
            <legend className="font-medium text-slate-900">Collectr portfolios to import</legend>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
              {portfolios.map(({ name, rows: size }) => (
                <label key={name} className="inline-flex min-h-6 min-w-0 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!portfoliosOff.has(name)}
                    onChange={() => preview.togglePortfolio(name)}
                    className="h-4 w-4 shrink-0 accent-[var(--pf-pokeblue)]"
                  />
                  <span className="min-w-0 break-words">
                    {name || "Without a name"} ({formatInteger(size)})
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>

      {(saved > 0 || leftOut.length > 0 || (outdated && !preview.isRetry)) && (
        <div className="space-y-1 text-sm text-slate-700">
          {saved > 0 && (
            <p className="font-medium text-amber-800">
              {`${count(saved, "row seems", "rows seem")} to be in your portfolio already, so ${
                saved === 1 ? "it is" : "they are"
              } not ticked.`}
            </p>
          )}
          {/* The message at the button says it as well after a failed try. */}
          {outdated && !preview.isRetry && (
            <p className="font-medium text-amber-800">
              We couldn&apos;t check your latest holdings, so a row you already have may still be ticked. We check
              again when you press Import.
            </p>
          )}
          {leftOut.length > 0 && (
            <p>
              {`Not listed: ${listOf(leftOut)}. Pokéfin only tracks sealed Pokémon products${
                otherLanguages > 0 ? " in English" : ""
              }.`}
            </p>
          )}
        </div>
      )}

      <RowGroup title="Please check" rows={groups.check} preview={preview} />
      <RowGroup title="Matched" rows={groups.ready} preview={preview} withTickAll />
      <RowGroup title="Not tracked by Pokéfin" rows={groups.other} preview={preview}>
        These are skipped. If you know one of them under another name, search for it.
      </RowGroup>
      {rows.length === 0 && <p className="text-sm text-slate-600">Tick a portfolio above to see its rows.</p>}
    </div>
  );
}

function Choice<T extends string>({ legend, options, value, onChange, disabled, children }: {
  legend: string;
  options: Array<{ value: T; label: string }>;
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** A hint. */
  children?: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} aria-describedby={`${name}-hint`} className="text-sm text-slate-700">
      <legend className="font-medium text-slate-900">{legend}</legend>
      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
        {options.map((option) => (
          <label key={option.value} className="inline-flex min-h-6 cursor-pointer items-center gap-2">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="h-4 w-4 accent-[var(--pf-pokeblue)]"
            />
            {option.label}
          </label>
        ))}
      </div>
      <p id={`${name}-hint`} aria-live="polite" className="mt-1 text-slate-600">
        {children}
      </p>
    </fieldset>
  );
}

function RowGroup({ title, rows, preview, withTickAll, children }: {
  title: string;
  rows: PreviewRow[];
  preview: ImportPreviewState;
  withTickAll?: boolean;
  children?: ReactNode;
}) {
  const [shown, setShown] = useState(PAGE);
  const listRef = useRef<HTMLUListElement>(null);
  // "Show more" goes away with the last page, so its focus goes to the first new row.
  useEffect(() => {
    if (shown > PAGE) listRef.current?.children[shown - PAGE]?.querySelector<HTMLElement>("input:enabled, button")?.focus();
  }, [shown]);
  if (rows.length === 0) return null;
  // Not the rows that are in the portfolio already: those need a tick of their own.
  const tickable = rows.filter(({ canTick, inPortfolio }) => canTick && inPortfolio === null);
  const isAllTicked = tickable.every(({ isTicked }) => isTicked);
  const left = rows.length - shown;

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">
          {`${title} (${formatInteger(rows.length)})`}
        </h3>
        {withTickAll && tickable.length > 1 && (
          <button
            type="button"
            onClick={() =>
              preview.tick(
                isAllTicked ? rows.filter(({ isTicked }) => isTicked) : tickable,
                !isAllTicked
              )
            }
            className="rounded px-2 py-1 text-sm font-medium text-[var(--pf-pokeblue)] hover:bg-blue-50"
          >
            {isAllTicked ? "Untick all" : "Tick all"}
          </button>
        )}
      </div>
      {children && <p className="text-sm text-slate-600">{children}</p>}
      <ul ref={listRef} className="space-y-2">
        {rows.slice(0, shown).map((row) => (
          <ImportRow
            key={row.item.id}
            row={row}
            currency={preview.currency}
            hasPrices={preview.hasPrices}
            onTick={(isTicked) => preview.tick([row], isTicked)}
            onEdit={(change) => preview.editRow(row.item, change)}
          />
        ))}
      </ul>
      {left > 0 && (
        <button
          type="button"
          onClick={() => setShown(shown + PAGE)}
          className="w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          {`Show ${formatInteger(Math.min(PAGE, left))} more of ${formatInteger(rows.length)}`}
        </button>
      )}
    </section>
  );
}
