type NoResultsProps = {
  /** The active search text, trimmed. Empty when only filters are active. */
  query: string;
  onClearFilters: () => void;
};

/**
 * The button goes away with this box. A keyboard user goes on at the search
 * field, or at the Filters button where the field is folded away. Not after a
 * tap: the phone would open its keyboard.
 */
function focusFilters() {
  const controls = document.querySelectorAll<HTMLElement>('[data-url-key="q"], [data-filters-toggle]');
  for (const control of controls) {
    control.focus();
    if (document.activeElement === control) return;
  }
}

export default function NoResults({ query, onClearFilters }: NoResultsProps) {
  return (
    <div
      role="status"
      className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center shadow-sm"
    >
      <p className="break-words text-base font-semibold text-slate-900">
        {query ? `No products match “${query}”` : "No products match these filters"}
      </p>
      <p className="mt-1 text-sm text-slate-600">
        {query
          ? "Check the spelling, try a shorter search, or clear the filters to see every product."
          : "Clear the filters to see every product."}
      </p>
      <button
        type="button"
        onClick={(event) => {
          if (event.detail === 0) focusFilters();
          onClearFilters();
        }}
        className="mt-4 inline-flex items-center rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors"
      >
        Clear filters
      </button>
    </div>
  );
}
