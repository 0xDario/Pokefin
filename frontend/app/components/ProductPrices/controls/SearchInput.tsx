interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Enter: the visitor has typed everything. */
  onEnter: () => void;
  placeholder?: string;
  ariaLabel?: string;
}

export default function SearchInput({
  value,
  onChange,
  onEnter,
  placeholder = "Name, set or code",
  ariaLabel = "Search products",
}: SearchInputProps) {
  return (
    <div className="relative w-full md:w-auto md:min-w-[260px]">
      <svg
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3-3" />
      </svg>
      <input
        type="text"
        enterKeyHint="search"
        data-url-key="q"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Not the Enter that takes over a word from an input method.
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault(); // or it also presses what gets the focus next
          onEnter();
        }}
        className="w-full min-h-[40px] pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] transition-colors"
      />
    </div>
  );
}
