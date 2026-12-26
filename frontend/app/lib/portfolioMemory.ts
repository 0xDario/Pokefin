/**
 * The portfolio as it was last shown, so that Back from a product finds the list
 * as it was, at once and at its full height, while it loads again. In memory
 * only, for one account, and gone when that account signs out (UploadPrivacy):
 * the next person at this computer must not see it, not even for a moment.
 */
import type {
  HoldingSort,
  HoldingWithProduct,
  PortfolioHistoryPoint,
  PortfolioPayload,
  PortfolioTimeframe,
} from "../components/Portfolio/types";

/**
 * Non-empty history already computed for this portfolio and this exact
 * holdings array, by timeframe, so going back to a range already viewed is
 * instant (F144 verifier). Any change to holdings (add, edit, delete,
 * refresh) produces a new array and so invalidates every entry.
 */
export type HistoryCache = {
  portfolioId: number;
  holdings: HoldingWithProduct[];
  byTimeframe: Partial<Record<PortfolioTimeframe, PortfolioHistoryPoint[]>>;
};

export type KeptPortfolio = {
  userId: string;
  data: PortfolioPayload;
  historyCache: HistoryCache | null;
  timeframe: PortfolioTimeframe;
  sort: HoldingSort;
};

let kept: KeptPortfolio | null = null;

export const getKeptPortfolio = (userId: string | null): KeptPortfolio | null =>
  kept !== null && kept.userId === userId ? kept : null;

export function keepPortfolio(portfolio: KeptPortfolio): void {
  kept = portfolio;
}

export function forgetPortfolio(): void {
  kept = null;
}
