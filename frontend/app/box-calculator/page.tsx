import type { Metadata } from "next";
import { Suspense } from "react";
import BoxCalculator from "../components/BoxCalculator/BoxCalculator";
import { buildBoosterPackData } from "../components/BoxCalculator/boosterPackData";
import CardRinkPromo from "../components/CardRinkPromo";
import {
  getCachedExchangeRate,
  getCachedMarketProductSummaries,
} from "../lib/serverMarketData";
import { logCaughtError } from "../lib/logger";

export const metadata: Metadata = {
  title: "Box Calculator",
  description:
    "Price any Pokémon TCG collection box against today's booster pack prices to see whether it is a good deal.",
};

export default async function BoxCalculatorPage() {
  // Server-fed like /market (review F143). Caught so a failed read degrades
  // to the browser fetch instead of failing the build or the regeneration.
  const [products, exchangeRate] = await Promise.all([
    getCachedMarketProductSummaries().catch((error: unknown) => {
      logCaughtError("box_calculator_initial_products_failed", error);
      return null;
    }),
    getCachedExchangeRate(),
  ]);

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
      {/* Suspense stays: BoxCalculator reads useSearchParams (?recipe=). */}
      <Suspense fallback={<div className="max-w-4xl mx-auto"><div className="h-64 bg-slate-100 rounded-xl animate-pulse" /></div>}>
        <BoxCalculator
          initialPackData={products ? buildBoosterPackData(products) : undefined}
          // date === null is the hard-coded fallback; let the browser try instead.
          initialExchangeRate={exchangeRate.date !== null ? exchangeRate.rate : undefined}
        />
      </Suspense>
      <CardRinkPromo variant="footer" />
    </main>
  );
}
