import type { Metadata } from "next";
import BoxCalculator from "../components/BoxCalculator/BoxCalculator";
import { buildBoosterPackData } from "../components/BoxCalculator/boosterPackData";
import CardRinkPromo from "../components/CardRinkPromo";
import { getCachedMarketProductSummaries } from "../lib/serverMarketData";
import { logCaughtError } from "../lib/logger";
import { OG_LOCALE, SITE_NAME } from "../lib/site";

export const metadata: Metadata = {
  title: "Box Calculator",
  description:
    "Price any Pokémon TCG collection box against today's booster pack prices to see whether it is a good deal.",
  // A shared recipe is named by ?recipe=, and this page is built once for all of
  // them. The layout's canonical link and og:url leave the query out, so share
  // sheets and previews would pass on the empty calculator. Without them they
  // use the address that was opened.
  alternates: { canonical: null },
  // Replaces the layout's block wholesale, and with it the image that
  // app/opengraph-image.tsx gives every page: the same without url.
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: OG_LOCALE,
    images: [
      {
        url: "/opengraph-image",
        type: "image/png",
        width: 1200,
        height: 630,
        alt: "Pokéfin: Pokémon sealed product prices, returns and trends",
      },
    ],
  },
};

export default async function BoxCalculatorPage() {
  // Server-fed like /market (review F143). Caught so a failed read degrades
  // to the browser fetch instead of failing the build or the regeneration.
  const products = await getCachedMarketProductSummaries().catch((error: unknown) => {
    logCaughtError("box_calculator_initial_products_failed", error);
    return null;
  });

  return (
    <main className="p-3 md:p-6">
      <div className="mb-5 md:mb-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
          Pokéfin Tools
        </p>
        <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
          Collection Box NAV Calculator
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Build a recipe for any collection box and see if it&apos;s a good deal based on today&apos;s market prices.
        </p>
      </div>
      <BoxCalculator initialPackData={products ? buildBoosterPackData(products) : undefined} />
      <CardRinkPromo />
    </main>
  );
}
