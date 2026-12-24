type NoResultsProps = {
  /** The active search text, trimmed. Empty when only filters are active. */
  query: string;
  onClearFilters: () => void;
};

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
        onClick={onClearFilters}
        className="mt-4 inline-flex items-center rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors"
      >
        Clear filters
      </button>
    </div>
  );
}
