function Tile() {
  return <div className="h-14 rounded-lg border border-slate-200 bg-white" />;
}

/** The outline of /product/[id], shown while the real page is on its way. */
export default function ProductSkeleton() {
  return (
    <div className="p-3 md:p-6">
      <span role="status" className="sr-only">
        Loading product…
      </span>
      <div className="animate-pulse motion-reduce:animate-none" aria-hidden="true">
        <div className="mb-4 h-4 w-48 rounded bg-slate-200" />

        <div className="grid gap-6 md:grid-cols-[300px_1fr]">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="h-72 w-full rounded-lg bg-slate-200" />
          </div>
          <div className="flex flex-col">
            <div className="h-3 w-24 rounded bg-slate-200" />
            <div className="mt-2 h-8 w-3/4 rounded bg-slate-200" />
            <div className="mt-2 h-4 w-1/2 rounded bg-slate-200" />
            <div className="mt-4 h-10 w-40 rounded bg-slate-200" />
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2">
              <Tile />
              <Tile />
              <Tile />
            </div>
          </div>
        </div>

        <div className="mt-6 rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm">
          <div className="mb-3 h-4 w-32 rounded bg-slate-200" />
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            {Array.from({ length: 8 }, (_, i) => (
              <Tile key={i} />
            ))}
          </div>
        </div>

        <div className="mt-6 rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm">
          <div className="h-64 w-full rounded-lg bg-slate-100" />
        </div>
      </div>
    </div>
  );
}
