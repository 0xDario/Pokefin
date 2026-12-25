import Link from "next/link";

type NotFoundPanelProps = {
  title: string;
  message: string;
};

export default function NotFoundPanel({ title, message }: NotFoundPanelProps) {
  return (
    <main className="p-3 md:p-6">
      <section className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 md:p-10 shadow-sm">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
          Error 404
        </p>
        <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
          {title}
        </h1>
        <p className="mt-2 text-slate-600">{message}</p>

        <form action="/prices" method="get" role="search" className="mt-5 flex gap-2 max-w-md">
          <input
            type="search"
            name="q"
            placeholder="Search sealed products…"
            aria-label="Search sealed products"
            className="min-w-0 flex-1 min-h-[42px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] transition-colors"
          />
          <button
            type="submit"
            className="shrink-0 rounded-lg bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white px-5 text-sm font-semibold transition-colors shadow-sm"
          >
            Search
          </button>
        </form>

        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/prices"
            className="rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] text-white px-4 py-2 text-sm font-semibold transition-colors shadow-sm"
          >
            Browse all products
          </Link>
          <Link
            href="/market"
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2 text-sm font-semibold transition-colors"
          >
            Market View
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2 text-sm font-semibold transition-colors"
          >
            Home
          </Link>
        </div>
      </section>
    </main>
  );
}
