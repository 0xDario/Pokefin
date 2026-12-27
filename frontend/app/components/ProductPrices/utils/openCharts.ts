/** The pages that remember it, each for itself: the same product can be on both. */
export type CardPage = "prices" | "home";

/**
 * The products whose chart is open on /prices and on the home page, kept until
 * the page is loaded again, as in Market View: Back from a product shows the
 * charts that were open, and the cards below them where they were. Used in the
 * browser only.
 */
const openCharts: Record<CardPage, Set<number>> = { prices: new Set(), home: new Set() };

export const isChartOpen = (page: CardPage, productId: number): boolean => openCharts[page].has(productId);

export function rememberChart(page: CardPage, productId: number, isOpen: boolean): void {
  if (isOpen) openCharts[page].add(productId);
  else openCharts[page].delete(productId);
}

/** Test helper: start as a new visitor. */
export function resetOpenChartsForTests(): void {
  openCharts.prices.clear();
  openCharts.home.clear();
}
