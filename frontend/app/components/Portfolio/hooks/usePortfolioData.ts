"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import {
  calculatePortfolioSummary,
  getPortfolioHistory,
} from "../../../lib/portfolio";
import { fetchPortfolio, PortfolioApiError } from "../../../lib/portfolioApi";
import { logCaughtError } from "../../../lib/logger";
import type {
  Portfolio,
  HoldingWithProduct,
  PortfolioSummary,
  PortfolioHistoryError,
  PortfolioHistoryPoint,
  PortfolioTimeframe,
} from "../types";

interface UsePortfolioDataReturn {
  portfolio: Portfolio | null;
  holdings: HoldingWithProduct[];
  summary: PortfolioSummary;
  history: PortfolioHistoryPoint[];
  /** True only until the first portfolio + holdings load for this user finishes. */
  loading: boolean;
  /** True while the chart's history for the current timeframe and holdings is loading. */
  historyLoading: boolean;
  /** Why the chart for the current timeframe could not be loaded, or null. */
  historyError: PortfolioHistoryError | null;
  /** Ask for the current timeframe's history again after a failure. */
  retryHistory: () => void;
  error: string | null;
  timeframe: PortfolioTimeframe;
  setTimeframe: (timeframe: PortfolioTimeframe) => void;
  /** Re-fetch portfolio + holdings in the background (after an import, or "Try Again"). */
  refresh: () => void;
  /** Put a holding returned by POST/PATCH into state; no refetch. */
  applyHoldingSaved: (holding: HoldingWithProduct) => void;
  applyHoldingDeleted: (holdingId: number) => void;
}

const TIMEFRAME_DAYS: Record<PortfolioTimeframe, number> = {
  "7D": 7,
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
  "ALL": 365,
};

type CoreState =
  | { userId: string; status: "ready"; portfolio: Portfolio; holdings: HoldingWithProduct[] }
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

/**
 * Non-empty history already computed for this portfolio and this exact
 * holdings array, by timeframe, so going back to a range already viewed is
 * instant (F144 verifier). Any change to holdings (add, edit, delete,
 * refresh) produces a new array and so invalidates every entry.
 */
type HistoryCache = {
  portfolioId: number;
  holdings: HoldingWithProduct[];
  byTimeframe: Partial<Record<PortfolioTimeframe, PortfolioHistoryPoint[]>>;
};

const NO_HOLDINGS: HoldingWithProduct[] = [];
const NO_HISTORY: PortfolioHistoryPoint[] = [];

/** Fixed strings only: never show a thrown error's own text to the user. */
function loadErrorMessage(err: unknown): string {
  if (err instanceof PortfolioApiError && err.status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (err instanceof PortfolioApiError && err.status === 503) {
    return "Service temporarily unavailable. Please try again.";
  }
  return "Failed to load portfolio";
}

/**
 * Two independent loads, each cancelled by its effect cleanup:
 *  - portfolio + holdings: one GET /api/portfolio per user, repeated only by
 *    refresh(). A timeframe click never refetches them (F144).
 *  - history: keyed on portfolio id, timeframe and the holdings array it is
 *    computed from. Aborting the previous request means a slow 1Y response can
 *    never land after a later 7D one (F053). A range already computed for the
 *    same holdings is served from the cache without a request.
 * `loading` is true only before the first data for this user, so a refresh or
 * a timeframe change never unmounts the dashboard (the table keeps its sort).
 * No setState runs synchronously in an effect body
 * (react-hooks/set-state-in-effect is an error in this repo).
 */
export function usePortfolioData(): UsePortfolioDataReturn {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [core, setCore] = useState<CoreState | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [lastHistory, setLastHistory] = useState<HistoryResult | null>(null);
  const [historyCache, setHistoryCache] = useState<HistoryCache | null>(null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [timeframe, setTimeframe] = useState<PortfolioTimeframe>("1M");
  const loadInFlight = useRef(false);

  useEffect(() => {
    if (userId === null) return;
    const controller = new AbortController();
    loadInFlight.current = true;
    fetchPortfolio(controller.signal).then(
      ({ portfolio, holdings }) => {
        if (controller.signal.aborted) return;
        loadInFlight.current = false;
        setCore({ userId, status: "ready", portfolio, holdings });
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        loadInFlight.current = false;
        logCaughtError("portfolio_data_fetch_failed", err);
        setCore({ userId, status: "error", errorText: loadErrorMessage(err) });
      }
    );
    return () => controller.abort();
  }, [userId, reloadToken]);

  const current = core !== null && core.userId === userId ? core : null;
  const portfolio = current?.status === "ready" ? current.portfolio : null;
  const holdings = current?.status === "ready" ? current.holdings : NO_HOLDINGS;
  const portfolioId = portfolio?.id ?? null;

  const cachedPoints =
    historyCache !== null &&
    historyCache.portfolioId === portfolioId &&
    historyCache.holdings === holdings
      ? historyCache.byTimeframe[timeframe]
      : undefined;
  const cacheHit = cachedPoints !== undefined;

  useEffect(() => {
    if (portfolioId === null || cacheHit) return;
    const controller = new AbortController();
    getPortfolioHistory(portfolioId, TIMEFRAME_DAYS[timeframe], holdings, controller.signal).then(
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
        setLastHistory({
          portfolioId,
          timeframe,
          holdings,
          attempt: historyAttempt,
          points: [],
          error: err instanceof PortfolioApiError && err.status === 401 ? "session-expired" : "failed",
        });
      }
    );
    return () => controller.abort();
  }, [portfolioId, timeframe, holdings, cacheHit, historyAttempt]);

  const lastForPortfolio =
    lastHistory !== null && lastHistory.portfolioId === portfolioId ? lastHistory : null;
  const lastIsCurrent =
    lastForPortfolio !== null &&
    lastForPortfolio.timeframe === timeframe &&
    lastForPortfolio.holdings === holdings &&
    lastForPortfolio.attempt === historyAttempt;
  const historyLoading = portfolioId !== null && !cacheHit && !lastIsCurrent;

  const summary = useMemo(() => calculatePortfolioSummary(holdings), [holdings]);

  const retryHistory = useCallback(() => setHistoryAttempt((attempt) => attempt + 1), []);

  const refresh = useCallback(() => {
    // After an error, drop back to the spinner so "Try Again" visibly works;
    // after a success, keep showing the current data while the refetch runs.
    setCore((prev) => (prev?.status === "error" ? null : prev));
    setReloadToken((token) => token + 1);
  }, []);

  // A refresh that is still running may have read the database before this
  // change, and its answer would undo it on screen. Start it again: the effect
  // cleanup aborts the old request.
  const restartPendingLoad = useCallback(() => {
    if (loadInFlight.current) setReloadToken((token) => token + 1);
  }, []);

  const applyHoldingSaved = useCallback((saved: HoldingWithProduct) => {
    setCore((prev) => {
      if (prev === null || prev.status !== "ready") return prev;
      const exists = prev.holdings.some((h) => h.id === saved.id);
      return {
        ...prev,
        holdings: exists
          ? prev.holdings.map((h) => (h.id === saved.id ? saved : h))
          : [saved, ...prev.holdings],
      };
    });
    restartPendingLoad();
  }, [restartPendingLoad]);

  const applyHoldingDeleted = useCallback((holdingId: number) => {
    setCore((prev) =>
      prev === null || prev.status !== "ready"
        ? prev
        : { ...prev, holdings: prev.holdings.filter((h) => h.id !== holdingId) }
    );
    restartPendingLoad();
  }, [restartPendingLoad]);

  return {
    portfolio,
    holdings,
    summary,
    // While a new range loads, keep showing the last settled chart (dimmed by
    // PortfolioChart) instead of blanking it.
    history: cachedPoints ?? lastForPortfolio?.points ?? NO_HISTORY,
    loading: userId !== null && current === null,
    historyLoading,
    historyError: !cacheHit && lastIsCurrent ? lastForPortfolio.error : null,
    retryHistory,
    error: current?.status === "error" ? current.errorText : null,
    timeframe,
    setTimeframe,
    refresh,
    applyHoldingSaved,
    applyHoldingDeleted,
  };
}
