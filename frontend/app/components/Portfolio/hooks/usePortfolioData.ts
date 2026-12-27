"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import { useCurrency } from "../../../context/CurrencyContext";
import { AUTH_MESSAGES } from "../../../lib/authErrors";
import { startImportRun, useImportEndings, useImportRun, type ImportRun } from "../../../lib/importRun";
import {
  getKeptPortfolio,
  keepPortfolio,
  openPortfolio,
  portfolioOf,
  useUnsavedChanges,
  type HistoryCache,
  type HoldingsChange,
  type LeftChange,
  type UnsavedChange,
} from "../../../lib/portfolioMemory";
import { figuresLoadedAt, isOld, retryGapMs, watchPage } from "../../../lib/pageAge";
import { calculatePortfolioSummary } from "../../../lib/portfolio";
import {
  addHolding as sendNewHolding,
  deleteHolding as sendDeletion,
  fetchPortfolio,
  fetchPortfolioHistory,
  importHoldingRows,
  updateHolding as sendUpdate,
  PortfolioApiError,
} from "../../../lib/portfolioApi";
import { NO_DAILY_RATES, toMoneyView, type MoneyView } from "../../../lib/purchaseCurrency";
import { logCaughtError } from "../../../lib/logger";
import { addSignature, isReplacedBy } from "../cards/holdingForm";
import type { ImportRowResult } from "../../../lib/portfolioInput";
import type { SessionNotice } from "../../../lib/sessionNotice";
import type {
  HoldingSort,
  HoldingWithProduct,
  NewHoldingInput,
  Portfolio,
  PortfolioPayload,
  PortfolioSummary,
  PortfolioHistoryError,
  PortfolioHistoryPoint,
  PortfolioTimeframe,
  UpdateHolding,
} from "../types";

/**
 * What to tell the visitor when a change was not made, or null when it was. The
 * dialog that asked for it says so, or `unsaved` does when `left` gives
 * something to keep: that dialog is gone, and maybe the page as well.
 */
export type WriteResult = Promise<string | null>;

interface UsePortfolioDataReturn {
  portfolio: Portfolio | null;
  holdings: HoldingWithProduct[];
  /** The currency on screen, with the rates to show costs and past values in it. */
  view: MoneyView;
  summary: PortfolioSummary;
  /** In USD, one point per day. */
  history: PortfolioHistoryPoint[];
  /** True only until there is a portfolio to show: from the first load, or from the last visit to this page. */
  loading: boolean;
  /** True while the holdings are from before an import, until they are loaded again or that fails. */
  loadingImported: boolean;
  /** True while the chart's history for the current timeframe and holdings is loading. */
  historyLoading: boolean;
  /** Why the chart for the current timeframe could not be loaded, or null. */
  historyError: PortfolioHistoryError | null;
  /** Ask for the current timeframe's history again after a failure. */
  retryHistory: () => void;
  /** The first load failed: there is nothing to show. */
  error: string | null;
  /** A later load failed: what is shown may be out of date. */
  outdated: boolean;
  /** The last load was refused because of too many requests: trying again helps after a minute. */
  busy: boolean;
  /** True while the load that refresh() started runs. */
  refreshing: boolean;
  timeframe: PortfolioTimeframe;
  setTimeframe: (timeframe: PortfolioTimeframe) => void;
  /** The order of the holdings. */
  sort: HoldingSort;
  setSort: (sort: HoldingSort) => void;
  /** Re-fetch portfolio + holdings in the background (after an import, or "Try Again"). */
  refresh: () => void;
  addHolding: (input: NewHoldingInput, left?: () => LeftChange | null) => WriteResult;
  updateHolding: (holdingId: number, updates: UpdateHolding, left?: () => LeftChange | null) => WriteResult;
  deleteHolding: (holdingId: number, left?: () => LeftChange | null) => WriteResult;
  /** Changes that failed after their dialog was closed or the page was left. */
  unsaved: readonly UnsavedChange[];
  /**
   * Save the `total` rows of an import. They may have been saved in another tab or
   * on another device since the list was made, so `choose` first gets the holdings
   * as they are now. It returns what to send, or the reason to send nothing, for a
   * visitor whose dialog is gone. `onAnswer` gets the results as they arrive. A
   * failure can leave a part of the rows saved, so the holdings are loaded again
   * once rows were sent. All of it goes on when the page is left: see `importRun`.
   */
  importHoldings: (
    total: number,
    choose: (latest: HoldingWithProduct[]) => NewHoldingInput[] | string,
    onAnswer: (results: ImportRowResult[]) => void
  ) => Promise<PortfolioApiError | null>;
  /** This account's last import, also one that was started before the page was left. */
  importRun: ImportRun | null;
}

const TIMEFRAME_DAYS: Record<PortfolioTimeframe, number | "all"> = {
  "7D": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
  "ALL": "all",
};

const UNCLEAR_ADD_MESSAGE =
  "We got no clear answer, so this may already be saved. Save it again without changes: it will not be added twice. To change something, close this form and check your holdings first.";
/** What to say when a write is stopped. By default, that nothing was changed. */
type StopTexts = { session?: SessionNotice; account?: string };
/** An import can have saved a part, now or in an earlier attempt. */
const IMPORT_STOPPED: StopTexts = {
  session: "import_stopped",
  account:
    "You signed in to another account in this browser, so your import stopped. Any rows saved before that are in the account you started with. This page now shows the other account.",
};
const IMPORT_NOT_CHECKED = "We couldn't check your portfolio for rows you already have.";
type WriteOptions = {
  left?: (failure: PortfolioApiError) => LeftChange | null;
  stopped?: StopTexts;
  /** Instead of the failure's own text. */
  unclearText?: string;
  /** What a holding that turned out to be deleted changes. */
  ifGone?: HoldingsChange;
  /** Whether this save, once it worked, settles one that had failed. */
  repeats?: (failed: LeftChange) => boolean;
};
const WRITE_FAILED_MESSAGE = "Something went wrong. Please try again.";

/**
 * Coming back to the tab loads the portfolio again when the last good load is
 * older than this: it can have been changed on another device. While the page
 * just stays on screen, it is only the prices that get old (isOld).
 */
export const RETURN_REFRESH_AGE_MS = 5 * 60_000;
/** Several changes in a row, such as deleting duplicates, load the chart once. */
export const CHART_AFTER_CHANGE_MS = 1_000;
/** From then on, somebody who waits for the holdings gets them at the rate that the page has. */
export const RATE_PATIENCE_MS = 2_000;

type CoreState =
  | {
      userId: string;
      status: "ready";
      data: PortfolioPayload;
      outdated: boolean;
      busy: boolean;
      isQuiet: boolean;
      /** The useImportEndings() of the last load that ended. Null: loaded before an import that this page missed. */
      endings: number | null;
    }
  | { userId: string; status: "error"; errorText: string };

/** The most recent settled history request, success or failure. */
type HistoryResult = {
  portfolioId: number;
  timeframe: PortfolioTimeframe;
  holdings: HoldingWithProduct[];
  attempt: number;
  points: PortfolioHistoryPoint[];
  error: PortfolioHistoryError | null;
};

const NO_HOLDINGS: HoldingWithProduct[] = [];
const NO_HISTORY: PortfolioHistoryPoint[] = [];
const NEWEST_FIRST: HoldingSort = { by: "purchase_date", direction: "desc" };

/** The answers to two changes can arrive in the wrong order. */
const withNewer = (list: HoldingWithProduct[], saved: HoldingWithProduct) =>
  list.map((h) => (h.id === saved.id && !(Date.parse(h.updated_at) > Date.parse(saved.updated_at)) ? saved : h));
/** Holdings that this tab asked to delete. Database ids are never used again. */
const deletedHere = new Set<number>();
/**
 * A repeated request answers with the holding that it added before. The answer
 * can also come after the visitor saw the holding on a later load and deleted it.
 */
const withAdded =
  (added: HoldingWithProduct): HoldingsChange =>
  (list) =>
    list.some(({ id }) => id === added.id) ? withNewer(list, added) : deletedHere.has(added.id) ? list : [added, ...list];
/** Not added when it is missing: then it was deleted before this answer arrived. */
const withEdited =
  (edited: HoldingWithProduct): HoldingsChange =>
  (list) =>
    withNewer(list, edited);
const without =
  (holdingId: number): HoldingsChange =>
  (list) =>
    list.filter(({ id }) => id !== holdingId);

/** Imported when it is needed: it is not among the page's first scripts. null: keep the one on screen. */
const loadExchangeRate = () =>
  import("../../../lib/exchangeRate").then(
    ({ fetchLatestExchangeRateClient }) => fetchLatestExchangeRateClient(),
    () => null
  );

/** The holdings before an import. Without them nothing is sent, so a lost answer is not "unclear" here. */
async function fetchLatestHoldings(account: Record<string, string>): Promise<HoldingWithProduct[]> {
  try {
    return (await fetchPortfolio(undefined, account)).holdings;
  } catch (err) {
    const known = err instanceof PortfolioApiError ? err : null;
    if (known?.reason === "signedOut" || known?.reason === "accountChanged") throw known;
    logCaughtError("portfolio_import_check_failed", err);
    throw new PortfolioApiError(IMPORT_NOT_CHECKED, known?.status ?? 0);
  }
}

const isBusy = (err: unknown) => err instanceof PortfolioApiError && err.status === 429;

/** Fixed strings only: a PortfolioApiError has them, any other error's text is never shown. */
function loadErrorMessage(err: unknown): string {
  if (err instanceof PortfolioApiError && err.status === 401) return AUTH_MESSAGES.sessionExpired;
  // Too many requests, or no connection: it says what helps.
  if (err instanceof PortfolioApiError && (err.status === 429 || err.status === 0)) return err.message;
  if (err instanceof PortfolioApiError && err.status === 503) {
    return "Service temporarily unavailable. Please try again.";
  }
  return "Failed to load portfolio";
}

/**
 * Two independent loads, each cancelled by its effect cleanup:
 *  - portfolio + holdings: one GET /api/portfolio per user, repeated only by
 *    refresh(), when an import ends, when the visitor comes back to the tab
 *    after a while, and every hour while the page is on screen. A timeframe
 *    click never refetches them (F144). Back on this page, the last answer is
 *    shown until the new one is there (portfolioMemory).
 *  - history: keyed on portfolio id, timeframe and the holdings array it is
 *    computed from. Aborting the previous request means a slow 1Y response can
 *    never land after a later 7D one (F053). A range already computed for the
 *    same holdings is served from the cache without a request.
 * `loading` is true only before the first data for this user, so a refresh or
 * a timeframe change never unmounts the dashboard (the table keeps its sort),
 * and a refresh that fails keeps what is shown and sets `outdated`.
 *
 * Every write goes through write(): it says which account the page shows, gives
 * the answer to the portfolio on screen, which may be another page than the one
 * that sent it (portfolioMemory), and lets the rest of the site know when the
 * session ended or another account signed in.
 * No setState runs synchronously in an effect body
 * (react-hooks/set-state-in-effect is an error in this repo).
 */
export function usePortfolioData(): UsePortfolioDataReturn {
  const { user, accountHeaders, accountChanged, sessionEnded, refreshSession } = useAuth();
  const { currency, exchangeRate, exchangeRateDate, takeExchangeRate } = useCurrency();
  const userId = user?.id ?? null;
  const importRun = useImportRun(userId);
  const importEndings = useImportEndings();

  // From the last visit to this page, while the holdings load again.
  const [kept] = useState(() => getKeptPortfolio(userId));
  const [core, setCore] = useState<CoreState | null>(
    kept && {
      userId: kept.userId,
      status: "ready",
      data: kept.data,
      outdated: false,
      busy: false,
      isQuiet: true,
      endings: importRun?.end ? null : importEndings,
    }
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [lastHistory, setLastHistory] = useState<HistoryResult | null>(null);
  const [historyCache, setHistoryCache] = useState<HistoryCache | null>(kept?.historyCache ?? null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [timeframe, setTimeframe] = useState<PortfolioTimeframe>(kept?.timeframe ?? "1M");
  const [sort, setSort] = useState<HoldingSort>(kept?.sort ?? NEWEST_FIRST);
  const loadInFlight = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  /** When the last load with all its prices ended, and when one was last started by a return to the tab. */
  const loadedAt = useRef(0);
  const returnedAt = useRef(0);
  /** When the visitor last changed a holding. */
  const changedAt = useRef(0);
  /** The running load was started by a return to the tab or the page, so the page must not show it. */
  const isQuietLoad = useRef(kept !== null);
  /** It replaces figures that have been on screen for a while, so the exchange rate has to come with it. */
  const bringsRate = useRef(false);
  const unsaved = useUnsavedChanges(userId);
  const loadingImported = core?.status === "ready" && core.userId === userId && core.endings !== importEndings;
  /** Somebody waits for what an import saved, also when a quiet load was running. */
  const isForImport = useEffectEvent(() => loadingImported);

  useEffect(() => {
    if (userId === null) return;
    const controller = new AbortController();
    loadInFlight.current = true;
    if (isForImport()) isQuietLoad.current = false;
    // Also for a visitor who comes from a page that was open for hours: the
    // rate came with that one.
    const withRate = bringsRate.current || isOld(figuresLoadedAt());
    const newRate = withRate ? loadExchangeRate() : null;
    let patience: ReturnType<typeof setTimeout> | undefined;
    const noPatience = new Promise<null>((resolve) => {
      // A load that nobody waits for takes as long as it takes: both change together.
      if (isQuietLoad.current && getKeptPortfolio(userId) !== null) return;
      patience = setTimeout(resolve, RATE_PATIENCE_MS, null);
    });
    Promise.all([
      fetchPortfolio(controller.signal, accountHeaders()),
      newRate && Promise.race([newRate, noPatience]),
    ]).then(
      ([data, rate]) => {
        if (controller.signal.aborted) return;
        loadInFlight.current = false;
        bringsRate.current = false;
        setRefreshing(false);
        const answeredAt = data.holdings.some((h) => h.products?.price_unavailable) ? 0 : Date.now();
        loadedAt.current = withRate && rate === null ? 0 : answeredAt;
        if (rate) takeExchangeRate(rate);
        else {
          void newRate?.then((late) => {
            if (late === null || controller.signal.aborted) return;
            loadedAt.current = answeredAt;
            takeExchangeRate(late);
          });
        }
        setCore({
          userId,
          status: "ready",
          data,
          outdated: false,
          busy: false,
          isQuiet: isQuietLoad.current,
          endings: importEndings,
        });
        isQuietLoad.current = false;
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        loadInFlight.current = false;
        isQuietLoad.current = false;
        setRefreshing(false);
        logCaughtError("portfolio_data_fetch_failed", err);
        if (err instanceof PortfolioApiError) {
          // The page's session gate then leads to the login form.
          if (err.reason === "signedOut") void refreshSession();
          if (err.reason === "accountChanged") accountChanged();
        }
        setCore((prev) =>
          prev?.status === "ready" && prev.userId === userId
            ? { ...prev, outdated: true, busy: isBusy(err), endings: importEndings }
            : { userId, status: "error", errorText: loadErrorMessage(err) }
        );
      }
    );
    return () => {
      clearTimeout(patience);
      controller.abort();
    };
  }, [userId, reloadToken, importEndings, accountHeaders, accountChanged, refreshSession, takeExchangeRate]);

  // A tab left open takes the newest holdings, prices and exchange rate.
  // Dialogs keep what they hold.
  useEffect(() => {
    if (userId === null) return;
    let isGone = false;
    const look = async (isReturn: boolean) => {
      if (loadInFlight.current) return;
      const now = Date.now();
      const isDue = isReturn ? now - loadedAt.current >= RETURN_REFRESH_AGE_MS : isOld(loadedAt.current);
      if (!isDue || now - returnedAt.current < retryGapMs(isReturn)) return;
      returnedAt.current = now;
      // First the session check that a return starts anyway: both would renew an old session.
      await refreshSession();
      if (isGone || loadInFlight.current) return;
      isQuietLoad.current = true;
      bringsRate.current = true;
      setReloadToken((token) => token + 1);
    };
    const stop = watchPage((isReturn) => void look(isReturn));
    return () => {
      isGone = true;
      stop();
    };
  }, [userId, refreshSession]);

  const current = core !== null && core.userId === userId ? core : null;
  const data = current?.status === "ready" ? current.data : null;
  const portfolio = data?.portfolio ?? null;
  const holdings = data?.holdings ?? NO_HOLDINGS;
  const portfolioId = portfolio?.id ?? null;

  useEffect(() => {
    if (userId !== null && data !== null) keepPortfolio({ userId, data, historyCache, timeframe, sort });
  }, [userId, data, historyCache, timeframe, sort]);

  const hasHoldings = holdings.length > 0;

  /** For this range, but maybe computed from the holdings as they were before. */
  const knownPoints =
    historyCache !== null && historyCache.portfolioId === portfolioId
      ? historyCache.byTimeframe[timeframe]
      : undefined;
  const cachedPoints = historyCache?.holdings === holdings ? knownPoints : undefined;
  const cacheHit = cachedPoints !== undefined;

  useEffect(() => {
    if (portfolioId === null || holdings.length === 0 || cacheHit) return;
    const controller = new AbortController();
    const load = () => fetchPortfolioHistory(TIMEFRAME_DAYS[timeframe], controller.signal, accountHeaders()).then(
      (points) => {
        if (controller.signal.aborted) return;
        setLastHistory({ portfolioId, timeframe, holdings, attempt: historyAttempt, points, error: null });
        // An empty series is not cached: ask again the next time this range
        // is selected.
        if (points.length === 0) return;
        setHistoryCache((prev) => ({
          portfolioId,
          holdings,
          byTimeframe: {
            ...(prev !== null && prev.portfolioId === portfolioId && prev.holdings === holdings
              ? prev.byTimeframe
              : {}),
            [timeframe]: points,
          },
        }));
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        logCaughtError("portfolio_history_fetch_failed", err);
        if (err instanceof PortfolioApiError && err.reason === "accountChanged") accountChanged();
        setLastHistory({
          portfolioId,
          timeframe,
          holdings,
          attempt: historyAttempt,
          points: [],
          error: err instanceof PortfolioApiError && err.status === 401 ? "session-expired" : isBusy(err) ? "busy" : "failed",
        });
      }
    );
    const wait = changedAt.current + CHART_AFTER_CHANGE_MS - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (wait > 0) timer = setTimeout(load, wait);
    else void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [portfolioId, timeframe, holdings, cacheHit, historyAttempt, accountHeaders, accountChanged]);

  const lastForPortfolio =
    lastHistory !== null && lastHistory.portfolioId === portfolioId ? lastHistory : null;
  const lastIsCurrent =
    lastForPortfolio !== null &&
    lastForPortfolio.timeframe === timeframe &&
    lastForPortfolio.holdings === holdings &&
    lastForPortfolio.attempt === historyAttempt;
  // What the chart showed for this range. The last answer can be for another one:
  // going back to a range already viewed asks for nothing.
  const lastForRange = lastForPortfolio?.timeframe === timeframe ? lastForPortfolio : null;
  const previousPoints =
    lastForRange === null ? knownPoints : lastForRange.error === null ? lastForRange.points : undefined;
  // After a return to the tab the chart changes when the new values are there, without dimming.
  const isQuietUpdate = current?.status === "ready" && current.isQuiet && previousPoints !== undefined;
  const historyLoading = hasHoldings && !cacheHit && !lastIsCurrent && !isQuietUpdate;

  const dailyRates = data?.daily_rates ?? NO_DAILY_RATES;
  const view = useMemo(
    () => toMoneyView({ currency, exchangeRate, exchangeRateDate }, dailyRates),
    [currency, exchangeRate, exchangeRateDate, dailyRates]
  );
  const summary = useMemo(() => calculatePortfolioSummary(holdings, view), [holdings, view]);

  const retryHistory = useCallback(() => setHistoryAttempt((attempt) => attempt + 1), []);

  const refresh = useCallback(() => {
    // After an error, drop back to the spinner so "Try Again" visibly works;
    // after a success, keep showing the current data while the refetch runs.
    setCore((prev) => (prev?.status === "error" ? null : prev));
    setRefreshing(true);
    isQuietLoad.current = false;
    setReloadToken((token) => token + 1);
  }, []);

  // A refresh that is still running may have read the database before this
  // change, and its answer would undo it on screen. Start it again: the effect
  // cleanup aborts the old request.
  const restartPendingLoad = useCallback(() => {
    if (loadInFlight.current) setReloadToken((token) => token + 1);
  }, []);

  const changeHoldings = useCallback(
    (change: HoldingsChange) => {
      changedAt.current = Date.now();
      setCore((prev) =>
        prev?.status === "ready"
          ? { ...prev, isQuiet: false, data: { ...prev.data, holdings: change(prev.data.holdings) } }
          : prev
      );
      restartPendingLoad();
    },
    [restartPendingLoad]
  );
  useEffect(() => {
    if (userId === null) return;
    return openPortfolio({ userId, change: changeHoldings, reload: refresh });
  }, [userId, changeHoldings, refresh]);

  const write = useCallback(
    async <T,>(
      send: (account: Record<string, string>) => Promise<T>,
      /** What the answer changes. */
      change: ((answer: T) => HoldingsChange) | null,
      { left, stopped = {}, unclearText, ifGone, repeats }: WriteOptions
    ): Promise<PortfolioApiError | null> => {
      if (userId === null) return new PortfolioApiError(AUTH_MESSAGES.sessionExpired, 401, "signedOut");
      const account = portfolioOf(userId);
      const fail = (failure: PortfolioApiError) => {
        const change = left?.(failure);
        if (change) account.leaveUnsaved(change, failure);
        return failure;
      };
      try {
        const answer = await send(accountHeaders());
        if (change) account.change(change(answer));
        if (repeats) account.settle(repeats);
        return null;
      } catch (err) {
        if (!(err instanceof PortfolioApiError)) {
          logCaughtError("portfolio_write_failed", err);
          return fail(new PortfolioApiError(WRITE_FAILED_MESSAGE, 0));
        }
        if (err.reason === "signedOut") sessionEnded(stopped.session);
        if (err.reason === "accountChanged") accountChanged(stopped.account);
        // It may have been saved all the same: show what the server has.
        if (err.reason === "unclear") account.reload();
        if (err.reason === "gone" && ifGone) account.change(ifGone);
        return fail(
          err.reason === "unclear" && unclearText ? new PortfolioApiError(unclearText, err.status, "unclear") : err
        );
      }
    },
    [userId, accountHeaders, accountChanged, sessionEnded]
  );

  const addHolding = useCallback(
    async (input: NewHoldingInput, left?: () => LeftChange | null) => {
      const signature = addSignature(input);
      const repeats = (failed: LeftChange) => failed.kind === "add" && failed.attempt.signature === signature;
      const options = { left, unclearText: UNCLEAR_ADD_MESSAGE, repeats };
      const failure = await write((account) => sendNewHolding(input, account), withAdded, options);
      return failure && failure.message;
    },
    [write]
  );
  const updateHolding = useCallback(
    async (holdingId: number, updates: UpdateHolding, left?: () => LeftChange | null) => {
      const repeats = (failed: LeftChange) =>
        failed.kind === "edit" && failed.holding.id === holdingId && isReplacedBy(failed, updates);
      // The visitor who deleted it while this was being saved needs no notice.
      const leftUnlessDeletedHere = ({ reason }: PortfolioApiError) =>
        reason === "gone" && deletedHere.has(holdingId) ? null : (left?.() ?? null);
      const options = { left: leftUnlessDeletedHere, ifGone: without(holdingId), repeats };
      const failure = await write((account) => sendUpdate(holdingId, updates, account), withEdited, options);
      return failure && failure.message;
    },
    [write]
  );
  const deleteHolding = useCallback(
    async (holdingId: number, left?: () => LeftChange | null) => {
      deletedHere.add(holdingId);
      const failure = await write((account) => sendDeletion(holdingId, account), () => without(holdingId), { left });
      return failure && failure.message;
    },
    [write]
  );
  const importHoldings = useCallback(
    async (
      total: number,
      choose: (latest: HoldingWithProduct[]) => NewHoldingInput[] | string,
      onAnswer: (results: ImportRowResult[]) => void
    ) => {
      if (userId === null) return new PortfolioApiError(AUTH_MESSAGES.sessionExpired, 401, "signedOut");
      const run = startImportRun(userId, total);
      const report = (results: ImportRowResult[]) => {
        run.answered(results);
        onAnswer(results);
      };
      const send = async (account: Record<string, string>) => {
        const latest = await fetchLatestHoldings(account);
        const page = portfolioOf(userId);
        page.change((list) => latest.reduce((all, holding) => withAdded(holding)(all), list));
        const rows = choose(latest);
        if (typeof rows === "string") {
          page.reload();
          throw new PortfolioApiError(rows, 0);
        }
        run.sends(rows.length);
        if (rows.length > 0) await importHoldingRows(rows, account, report);
      };
      const failure = await write(send, null, { stopped: IMPORT_STOPPED });
      run.ended(failure);
      return failure;
    },
    [userId, write]
  );

  return {
    portfolio,
    holdings,
    view,
    summary,
    // While a range loads, keep showing its previous chart, or else the last
    // settled one (dimmed by PortfolioChart), instead of blanking it.
    history: hasHoldings
      ? (cachedPoints ?? previousPoints ?? lastForPortfolio?.points ?? NO_HISTORY)
      : NO_HISTORY,
    loading: userId !== null && current === null,
    loadingImported,
    historyLoading,
    historyError: hasHoldings && !cacheHit && lastIsCurrent ? lastForPortfolio.error : null,
    retryHistory,
    error: current?.status === "error" ? current.errorText : null,
    outdated: current?.status === "ready" && current.outdated,
    busy: current?.status === "ready" && current.busy,
    refreshing,
    timeframe,
    setTimeframe,
    sort,
    setSort,
    refresh,
    addHolding,
    updateHolding,
    deleteHolding,
    unsaved,
    importHoldings,
    importRun,
  };
}
