/**
 * The products whose chart is open in Market View, kept until the page is loaded
 * again: Back from a product finds the row that led there only when the charts
 * above it are open again. Read and changed in the browser only.
 */
let openCharts: ReadonlySet<number> = new Set();

export const getOpenCharts = (): ReadonlySet<number> => openCharts;

/** Returns the new set, for React state. */
export function setChartOpen(productId: number, isOpen: boolean): ReadonlySet<number> {
  const next = new Set(openCharts);
  if (isOpen) next.add(productId);
  else next.delete(productId);
  openCharts = next;
  return next;
}

/** Test helper: start as a new visitor. */
export function resetOpenChartsForTests(): void {
  openCharts = new Set();
}
