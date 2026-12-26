"use client";

import { useMemo, useState } from "react";
import { convertUsd, type Currency } from "../../../../lib/currency";
import { formatInteger } from "../../../../lib/format";
import type { ImportItem, ProcessedImport } from "../../../../lib/import";
import type { DateOrder } from "../../../../lib/importFile";
import {
  findInPortfolio,
  isReady,
  isUnitUnclear,
  portfoliosOf,
  rowProblems,
  rowValues,
  toHolding,
  type FileChoices,
  type InPortfolio,
  type RowEdit,
  type RowValues,
} from "../../../../lib/importRows";
import type { PortfolioApiError } from "../../../../lib/portfolioApi";
import { IMPORT_MAX_ROWS_PER_REQUEST, type ImportRowResult } from "../../../../lib/portfolioInput";
import { HOLDINGS_LIMIT } from "../../../../lib/rowLimits";
import type { HoldingWithProduct, NewHoldingInput } from "../../types";

export type RowOutcome =
  /** `before`: the holdings there were when the row was sent. */
  | { status: "imported"; before: ReadonlySet<number> }
  | { status: "failed"; reason: string }
  /** No answer came back, so it may be saved. */
  | { status: "unclear"; before: ReadonlySet<number> };

/** One row of the file as the preview shows it. */
export type PreviewRow = {
  item: ImportItem;
  edit: RowEdit | undefined;
  values: RowValues;
  problems: string[];
  inPortfolio: InPortfolio | null;
  /** How many the portfolio holds, all from another day. Null when the row says something else about it. */
  held: number | null;
  outcome: RowOutcome | null;
  /** This import saved it. */
  isSaved: boolean;
  canTick: boolean;
  isTicked: boolean;
  /** It is saved, or may be: what the row says must stay what was sent. */
  isLocked: boolean;
};

/** Sends the rows, reports the answers as they come, and says what went wrong if anything did. */
export type SendRows = (
  rows: NewHoldingInput[],
  onAnswer: (results: ImportRowResult[]) => void
) => Promise<PortfolioApiError | null>;

/** What to save as the cost of a row that has none: today's market price, or nothing paid. */
export type MissingCost = "market" | "zero";

const NO_ITEMS: ImportItem[] = [];
const NO_DECISIONS = {
  currency: null as Currency | null,
  dateOrder: null as DateOrder | null,
  missingCost: null as MissingCost | null,
  portfoliosOff: new Set() as ReadonlySet<string>,
  edits: new Map() as ReadonlyMap<number, RowEdit>,
  ticks: new Map() as ReadonlyMap<number, boolean>,
  outcomes: new Map() as ReadonlyMap<number, RowOutcome>,
};
const without = <T,>(map: ReadonlyMap<number, T>, ids: number[]) =>
  new Map([...map].filter(([id]) => !ids.includes(id)));
const rowsText = (count: number) => `${formatInteger(count)} ${count === 1 ? "row" : "rows"}`;

/** What stopped the import: too many rows to start it, or a problem while it ran. */
type Failure = { notice: string } | { problem: PortfolioApiError; sent: number[] };

function failureText(failure: PortfolioApiError, saved: number, sent: number): string {
  const start = saved > 0 ? `${formatInteger(saved)} of ${rowsText(sent)} are in your portfolio now. ` : "";
  if (failure.reason !== "unclear") {
    return start ? `${start}The rest was not imported: ${failure.message}` : failure.message;
  }
  return `${start}We got no answer for ${start ? "the rest" : "your rows"}, so some of them may be saved too. Check the connection, then import the rows that are still ticked. Nothing is added twice.`;
}

/**
 * What the visitor decided about each row, and the import itself. The rows on
 * screen are derived from that and from the holdings, so a row that turns out to
 * be saved already loses its tick, also after an answer got lost.
 */
export function useImportPreview(
  data: ProcessedImport | null,
  holdings: readonly HoldingWithProduct[],
  { currency: siteCurrency, exchangeRate }: { currency: Currency; exchangeRate: number | null },
  send: SendRows
) {
  const items = data?.items ?? NO_ITEMS;
  const [decisions, setDecisions] = useState(NO_DECISIONS);
  const { dateOrder, missingCost, portfoliosOff, edits, ticks, outcomes } = decisions;
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  const currency = decisions.currency ?? data?.currency?.value ?? siteCurrency;
  const hasPrices = data?.hasPrices ?? true;
  /** Today's market prices cannot be given in the currency of the file. */
  const isRateMissing = currency !== "USD" && exchangeRate === null;
  const portfolios = useMemo(() => portfoliosOf(items), [items]);

  const allRows = useMemo(() => {
    const choices: FileChoices = {
      currency,
      dateOrder,
      missingCost: (product) => {
        if (missingCost === null) return null;
        if (missingCost === "zero") return 0;
        const usd = product?.usd_price ?? null;
        // First what choosing a product would not change.
        if (usd === null && (product?.price_unavailable ?? !hasPrices)) return "prices";
        if (isRateMissing) return "rate";
        if (product === null) return "product";
        const price = convertUsd(usd, currency, exchangeRate);
        return price === null ? "price" : Math.round(price * 100) / 100;
      },
    };
    const used = items
      // A row that was sent keeps its holding, also when its portfolio is switched off.
      .filter((item) => !portfoliosOff.has(item.portfolio) || outcomes.has(item.id))
      .map((item) => ({
        item,
        edit: edits.get(item.id),
        values: rowValues(item, edits.get(item.id), choices),
        outcome: outcomes.get(item.id) ?? null,
      }));
    const { found, held } = findInPortfolio(
      used.map(({ item, values, outcome }) => ({
        id: item.id,
        values,
        sent:
          outcome && outcome.status !== "failed"
            ? { before: outcome.before, isAnswered: outcome.status === "imported" }
            : null,
      })),
      holdings
    );
    return used.map(({ item, edit, values, outcome }): PreviewRow => {
      const inPortfolio = found.get(item.id) ?? null;
      const isSaved = inPortfolio === "saved";
      const canTick = isReady(values) && !isSaved;
      const isTickedAtFirst = inPortfolio === null && !isUnitUnclear(item, edit);
      return {
        item,
        edit,
        values,
        problems: rowProblems(item, values, edit, currency),
        inPortfolio,
        held: held.get(item.id) ?? null,
        outcome,
        isSaved,
        canTick,
        isTicked: canTick && (ticks.get(item.id) ?? isTickedAtFirst),
        isLocked: outcome?.status === "imported" || outcome?.status === "unclear",
      };
    });
  }, [items, portfoliosOff, edits, dateOrder, missingCost, hasPrices, isRateMissing, currency, exchangeRate, outcomes, holdings, ticks]);
  const rows = useMemo(
    () => allRows.filter(({ item }) => !portfoliosOff.has(item.portfolio)),
    [allRows, portfoliosOff]
  );

  const ticked = rows.filter(({ isTicked }) => isTicked);

  const decide = (change: (current: typeof NO_DECISIONS) => Partial<typeof NO_DECISIONS>) => {
    setFailure(null);
    setDecisions((current) => ({ ...current, ...change(current) }));
  };

  const tick = (ids: number[], isTicked: boolean) =>
    decide((current) => ({ ticks: new Map([...current.ticks, ...ids.map((id) => [id, isTicked] as const)]) }));

  /** A corrected row is ticked again as soon as nothing is missing. */
  const editRow = ({ id, unitDoubt, product }: ImportItem, change: RowEdit) => {
    const chosen = edits.get(id)?.product ?? product;
    if (chosen && change.product?.id === chosen.id) {
      // Only its price arrived.
      setDecisions((current) => ({
        ...current,
        edits: new Map(current.edits).set(id, { ...current.edits.get(id), product: change.product }),
      }));
      return;
    }
    decide((current) => ({
      edits: new Map(current.edits).set(id, { ...current.edits.get(id), ...change }),
      // Such a row does not tick itself, so correcting it must not untick it.
      ticks:
        unitDoubt !== null && change.product === undefined && current.ticks.get(id)
          ? current.ticks
          : without(current.ticks, [id]),
      // The reason it failed may be gone. A row that is saved cannot be edited.
      outcomes: without(current.outcomes, [id]),
    }));
  };

  const togglePortfolio = (name: string) =>
    decide((current) => ({
      portfoliosOff: current.portfoliosOff.has(name)
        ? new Set([...current.portfoliosOff].filter((other) => other !== name))
        : new Set([...current.portfoliosOff, name]),
    }));

  /** Resolves to whether every row got an answer. */
  const run = async (): Promise<boolean> => {
    const sent: Array<{ id: number; holding: NewHoldingInput; as: RowEdit }> = [];
    let isNew = 0;
    for (const { item, values, outcome } of ticked) {
      if (!isReady(values)) continue;
      const { product, quantity, cost, date } = values;
      sent.push({
        id: item.id,
        holding: toHolding(item, values, currency),
        as: { product, quantity: String(quantity), cost: String(cost), date },
      });
      if (outcome?.status !== "unclear") isNew += 1;
    }
    const room = Math.max(0, HOLDINGS_LIMIT - holdings.length);
    if (isNew > room) {
      setFailure({
        notice: `Your portfolio can hold ${formatInteger(HOLDINGS_LIMIT)} holdings and has room for ${formatInteger(room)} more. Untick ${rowsText(isNew - room)} to go on.`,
      });
      return false;
    }

    setFailure(null);
    setProgress({ done: 0, total: sent.length });
    // A row that is saved, or may be, keeps the values and the currency it was
    // sent with, whatever is chosen for the rest of the file afterwards.
    const record = (answers: Array<[index: number, outcome: RowOutcome]>) =>
      setDecisions((current) => {
        const fixed = answers.filter(([, { status }]) => status !== "failed");
        return {
          ...current,
          currency,
          outcomes: new Map([...current.outcomes, ...answers.map(([i, outcome]) => [sent[i].id, outcome] as const)]),
          edits: new Map([...current.edits, ...fixed.map(([i]) => [sent[i].id, sent[i].as] as const)]),
        };
      });
    const before: ReadonlySet<number> = new Set(holdings.map(({ id }) => id));
    let answered = 0;
    const problem = await send(
      sent.map(({ holding }) => holding),
      (results) => {
        answered += results.length;
        record(
          results.map(({ index, status, error }) => [
            index,
            status === "error"
              ? { status: "failed", reason: error ?? "It could not be saved. Please try again." }
              : { status: "imported", before },
          ])
        );
        setProgress({ done: answered, total: sent.length });
      }
    );
    setProgress(null);
    if (!problem) return true;
    if (problem.reason === "unclear") {
      const lost = sent.slice(answered, answered + IMPORT_MAX_ROWS_PER_REQUEST);
      record(lost.map((_, i) => [answered + i, { status: "unclear", before }]));
      // Whether they are ticked now depends on what the portfolio turns out to hold.
      setDecisions((current) => ({ ...current, ticks: without(current.ticks, lost.map(({ id }) => id)) }));
    }
    setFailure({ problem, sent: sent.map(({ id }) => id) });
    return false;
  };

  const savedIds = new Set(allRows.flatMap(({ item, isSaved }) => (isSaved ? [item.id] : [])));
  // Counted again when the holdings arrive: rows without an answer may be among them.
  const sentAndSaved = failure && "sent" in failure ? failure.sent.filter((id) => savedIds.has(id)).length : 0;
  const isAllSaved = failure !== null && "sent" in failure && sentAndSaved === failure.sent.length;

  return {
    rows,
    ticked: ticked.length,
    currency,
    setCurrency: (chosen: Currency) => decide(() => ({ currency: chosen })),
    /** Rows that are saved, or may be, have the currency they were sent with. */
    isCurrencyLocked: rows.some(({ isLocked }) => isLocked),
    dateOrder,
    setDateOrder: (chosen: DateOrder) => decide(() => ({ dateOrder: chosen })),
    missingCost,
    hasPrices,
    isRateMissing,
    /** Rows that did not get today's market price, because there is none. */
    unpriced: rows.filter(({ values }) => values.costNotFilled === "price").length,
    setMissingCost: (chosen: MissingCost) => decide(() => ({ missingCost: chosen })),
    portfolios,
    portfoliosOff,
    togglePortfolio,
    tick,
    editRow,
    run,
    progress,
    /** The answers got lost, but every row that was sent is in the portfolio. */
    isAllSaved,
    clearFailure: () => setFailure(null),
    failure:
      failure === null ? null
      : "notice" in failure ? failure.notice
      : failureText(failure.problem, sentAndSaved, failure.sent.length),
    /** For a new file. */
    reset: () => decide(() => NO_DECISIONS),
    result: {
      imported: savedIds.size,
      failed: rows.flatMap(({ item, outcome }) =>
        outcome?.status === "failed" ? [{ item, reason: outcome.reason }] : []
      ),
      total: items.length,
    },
  };
}

export type ImportPreviewState = ReturnType<typeof useImportPreview>;
