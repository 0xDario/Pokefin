/**
 * The products whose chart is open on /prices, kept until the page is loaded
 * again, as in Market View: Back from a product shows the charts that were open,
 * and the cards below them where they were. Used in the browser only.
 */
const openCharts = new Set<number>();

export const isChartOpen = (productId: number): boolean => openCharts.has(productId);

export function rememberChart(productId: number, isOpen: boolean): void {
  if (isOpen) openCharts.add(productId);
  else openCharts.delete(productId);
}

/** Test helper: start as a new visitor. */
export function resetOpenChartsForTests(): void {
  openCharts.clear();
}
