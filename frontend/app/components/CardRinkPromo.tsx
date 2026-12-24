import Link from "next/link";
import { PROMO_RELATIONSHIP_LABEL, STORE_NAME, STORE_URL } from "../content/disclosures";

const CATEGORIES = [
  { label: "Sealed Products", sub: "Booster boxes, ETBs, bundles & more" },
  { label: "Single Cards", sub: "Find the exact cards you need" },
  { label: "Graded Slabs", sub: "PSA, CGC, BGS certified cards" },
];

/**
 * The one CardRinkTCG promotion a page may show (review F097).
 *
 * Placement rule: at most once per page, as the last child of the page's
 * <main>, after the primary content. Never inside a data view (MarketView,
 * ProductPrices) and never above a table or grid.
 *
 * An <aside> labelled with the store relationship (content/disclosures.ts),
 * not a footer element: it is related, promotional content, and the site footer is
 * Footer.tsx. The store's name as text replaces the old ball glyph, which
 * was a third-party trademark.
 */
export default function CardRinkPromo() {
  return (
    <aside aria-label={PROMO_RELATIONSHIP_LABEL} className="mt-12 pt-8">
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="max-w-4xl mx-auto">
          <div className="flex flex-col items-center text-center gap-3 mb-6">
            {/* Wordmark in place of the old decorative glyph. aria-hidden because the
                paragraph below names the store, so screen readers hear it once. */}
            <p aria-hidden="true" className="text-xl font-bold tracking-tight text-slate-900">
              {STORE_NAME}
            </p>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
              {PROMO_RELATIONSHIP_LABEL}
            </p>
            <h2 className="text-2xl font-bold text-slate-900">Ready to start collecting?</h2>
            <p className="text-slate-600 max-w-xl">
              Visit <span className="font-semibold text-slate-900">CardRinkTCG.ca</span>{" "}
              for Pokémon sealed products, singles, and graded slabs.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-7">
            {CATEGORIES.map((item) => (
              <div
                key={item.label}
                className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-4 text-center"
              >
                <h3 className="font-semibold text-slate-900">{item.label}</h3>
                <p className="text-xs text-slate-500 mt-1">{item.sub}</p>
              </div>
            ))}
          </div>

          <div className="text-center">
            <Link
              href={STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white px-8 py-3 rounded-lg font-semibold transition-colors shadow-sm"
            >
              Shop CardRinkTCG.ca →
            </Link>
          </div>
        </div>
      </div>
    </aside>
  );
}
