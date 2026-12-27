"use client";

import { useCallback, useMemo, useState } from "react";
import { DEFAULT_CURRENCY, convertUsd, type Currency } from "../../../../lib/currency";
import { formatInteger } from "../../../../lib/format";
import type { ImportItem, ProcessedImport } from "../../../../lib/import";
import type { DateOrder } from "../../../../lib/importFile";
import {
  findInPortfolio,
  isCorrected,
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
  /** The holding with another product of the set, when that is what `inPortfolio` says. */
  otherProduct: HoldingWithProduct | null;
  /** How many the portfolio holds, all from another day. Null when the row says something else about it. */
  held: number | null;
  outcome: RowOutcome | null;
  /** This import saved it. */
  isSaved: boolean;
  canTick: boolean;
  isTicked: boolean;
  /** The visitor corrected it or changed its tick, and it is not saved. */
  isChanged: boolean;
  /** It is saved, or may be: what the row says must stay what was sent. */
  isLocked: boolean;
};

/**
 * Loads the holdings, has `choose` say which rows to send or why none, sends them
 * and reports the answers as they come. Resolves to what went wrong, if anything did.
 */
export type SendRows = (
  total: number,
  choose: (latest: HoldingWithProduct[]) => NewHoldingInput[] | string,
  onAnswer: (results: ImportRowResult[]) => void
) => Promise<PortfolioApiError | null>;

/** What to save as the cost of a row that has none: today's market price, or nothing paid. */
export type MissingCost = "market" | "zero";

/** `seenAs`: what the list said about the row when the visitor ticked or unticked it. */
type Tick = { isTicked: boolean; seenAs: InPortfolio | null };

const NO_ITEMS: ImportItem[] = [];
const NO_DECISIONS = {
  currency: DEFAULT_CURRENCY as Currency,
  dateOrder: null as DateOrder | null,
  missingCost: null as MissingCost | null,
  portfoliosOff: new Set() as ReadonlySet<string>,
  edits: new Map() as ReadonlyMap<number, RowEdit>,
  ticks: new Map() as ReadonlyMap<number, Tick>,
  outcomes: new Map() as ReadonlyMap<number, RowOutcome>,
};
const without = <T,>(map: ReadonlyMap<number, T>, ids: number[]) =>
  new Map([...map].filter(([id]) => !ids.includes(id)));
const rowsText = (count: number) => `${formatInteger(count)} ${count === 1 ? "row" : "rows"}`;

const NOT_CHECKED =
  "We couldn't check your portfolio for rows you already have, so your rows were not sent. Check your connection, then try again in a moment.";

function arrivedText(arrived: number, left: number): string {
  const [are, they] = arrived === 1 ? ["is", "it is"] : ["are", "they are"];
  return `${rowsText(arrived)} ${are} in your portfolio by now, so ${they} not ticked any more and nothing was sent. ${
    left === 0 ? "There is nothing left to import." : "See the remarks in the list, then import the rest."
  }`;
}

/** What stopped the import: something to settle before it starts, or a problem while it ran. */
type Failure = { notice: string; isRetry?: boolean } | { problem: PortfolioApiError; sent: number[] };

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
  exchangeRate: number | null,
  send: SendRows
) {
  const items = data?.items ?? NO_ITEMS;
  const [decisions, setDecisions] = useState(NO_DECISIONS);
  const { currency, dateOrder, missingCost, portfoliosOff, edits, ticks, outcomes } = decisions;
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** The holdings are on their way, to compare the rows with them before any is sent. */
  const [isChecking, setIsChecking] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const hasPrices = data?.hasPrices ?? true;
  /** Today's market prices cannot be given in the currency of the file. */
  const isRateMissing = currency !== "USD" && exchangeRate === null;
  const portfolios = useMemo(() => portfoliosOf(items), [items]);

  const compareWith = useCallback((current: readonly HoldingWithProduct[]) => {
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
    // All of them, also of the portfolios that are switched off: their holdings are taken.
    const used = items.map((item) => ({
      item,
      edit: edits.get(item.id),
      values: rowValues(item, edits.get(item.id), choices),
      outcome: outcomes.get(item.id) ?? null,
    }));
    const findings = findInPortfolio(
      used.map(({ item, values, outcome }) => ({
        id: item.id,
        values,
        sent:
          outcome && outcome.status !== "failed"
            ? { before: outcome.before, isAnswered: outcome.status === "imported" }
            : null,
        isOff: portfoliosOff.has(item.portfolio),
      })),
      current
    );
    return used.map(({ item, edit, values, outcome }): PreviewRow => {
      const inPortfolio = findings.found.get(item.id) ?? null;
      const isSaved = inPortfolio === "saved";
      const canTick = isReady(values) && !isSaved;
      const isTickedAtFirst = inPortfolio === null && !isUnitUnclear(item, edit);
      const tick = ticks.get(item.id);
      // Not a tick from before the list said that the row is in the portfolio.
      const isTickValid = tick !== undefined && (!tick.isTicked || tick.seenAs === inPortfolio);
      const isTicked = canTick && (isTickValid ? tick.isTicked : isTickedAtFirst);
      const isLocked = outcome?.status === "imported" || outcome?.status === "unclear";
      return {
        item,
        edit,
        values,
        problems: rowProblems(item, values, edit, currency),
        inPortfolio,
        otherProduct: findings.otherProduct.get(item.id) ?? null,
        held: findings.held.get(item.id) ?? null,
        outcome,
        isSaved,
        canTick,
        isTicked,
        isChanged: !isLocked && (isCorrected(item, edit) || (canTick && isTicked !== isTickedAtFirst)),
        isLocked,
      };
    });
  }, [items, portfoliosOff, edits, dateOrder, missingCost, hasPrices, isRateMissing, currency, exchangeRate, outcomes, ticks]);
  const allRows = useMemo(() => compareWith(holdings), [compareWith, holdings]);
  const rows = useMemo(
    () => allRows.filter(({ item }) => !portfoliosOff.has(item.portfolio)),
    [allRows, portfoliosOff]
  );

  const ticked = rows.filter(({ isTicked }) => isTicked);

  const decide = (change: (current: typeof NO_DECISIONS) => Partial<typeof NO_DECISIONS>) => {
    setFailure(null);
    setDecisions((current) => ({ ...current, ...change(current) }));
  };

  const tick = (changed: readonly PreviewRow[], isTicked: boolean) =>
    decide((current) => ({
      ticks: new Map([
        ...current.ticks,
        ...changed.map(({ item, inPortfolio }) => [item.id, { isTicked, seenAs: inPortfolio }] as const),
      ]),
    }));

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
        unitDoubt !== null && change.product === undefined && current.ticks.get(id)?.isTicked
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

  /**
   * Resolves to whether every row got an answer. It goes on when the visitor leaves
   * the page, so everything that sending the rows needs is in here.
   */
  const run = async (): Promise<boolean> => {
    const sent: Array<{ id: number; holding: NewHoldingInput; as: RowEdit }> = [];
    let before: ReadonlySet<number> = new Set();
    let answered = 0;
    /** Why no row is sent, or null when they are. */
    let stop: Failure | null = { notice: NOT_CHECKED, isRetry: true };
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

    // They may have been imported in another tab or on another device since the
    // list was made. The list cannot be changed while this runs.
    const choose = (latest: HoldingWithProduct[]): NewHoldingInput[] | string => {
      setIsChecking(false);
      const asSeen = new Map(ticked.map(({ item, inPortfolio }) => [item.id, inPortfolio]));
      const rowsNow = compareWith(latest).filter(({ item }) => asSeen.has(item.id));
      // Not a row that the visitor ticked although the list said that it is there.
      const arrived = rowsNow.flatMap(({ item, inPortfolio, isSaved }) =>
        inPortfolio !== null && !isSaved && inPortfolio !== asSeen.get(item.id) ? [item.id] : []
      );
      const toSend = rowsNow.filter(({ item, isTicked }) => isTicked && !arrived.includes(item.id));
      if (arrived.length > 0) {
        setDecisions((current) => ({ ...current, ticks: without(current.ticks, arrived) }));
        stop = { notice: arrivedText(arrived.length, toSend.length) };
        return `${rowsText(arrived.length)} ${arrived.length === 1 ? "is" : "are"} in your portfolio by now, so nothing was sent.`;
      }

      let isNew = 0;
      for (const { item, values, outcome } of toSend) {
        if (!isReady(values)) continue;
        const { product, quantity, cost, date } = values;
        sent.push({
          id: item.id,
          holding: toHolding(item, values, currency),
          as: { product, quantity: String(quantity), cost: String(cost), date },
        });
        if (outcome?.status !== "unclear") isNew += 1;
      }
      const room = Math.max(0, HOLDINGS_LIMIT - latest.length);
      if (isNew > room) {
        const text = `Your portfolio can hold ${formatInteger(HOLDINGS_LIMIT)} holdings and has room for ${formatInteger(room)} more.`;
        stop = { notice: `${text} Untick ${rowsText(isNew - room)} to go on.` };
        return text;
      }

      stop = null;
      before = new Set(latest.map(({ id }) => id));
      // None are left when all of them had arrived before, and only the answer was lost.
      if (sent.length > 0) setProgress({ done: 0, total: sent.length });
      return sent.map(({ holding }) => holding);
    };

    setFailure(null);
    setIsChecking(true);
    const problem = await send(ticked.length, choose, (results) => {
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
    });
    setIsChecking(false);
    setProgress(null);
    if (!problem) return true;
    if (stop) {
      setFailure(stop);
      return false;
    }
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
    isChecking,
    progress,
    /** The visitor corrected or ticked something that is not saved. */
    isChanged: allRows.some(({ isChanged }) => isChanged),
    /** The answers got lost, but every row that was sent is in the portfolio. */
    isAllSaved,
    clearFailure: () => setFailure(null),
    /** The rows were not sent for a reason that may be gone at the next try. */
    isRetry: failure !== null && "notice" in failure && failure.isRetry === true,
    failure:
      failure === null ? null
      : "notice" in failure ? failure.notice
      : failureText(failure.problem, sentAndSaved, failure.sent.length),
    /** For a new file, with the currency its costs seem to be in. */
    reset: (preset: Currency) => decide(() => ({ ...NO_DECISIONS, currency: preset })),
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
