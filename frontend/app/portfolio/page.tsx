"use client";

import { useAuth } from "../context/AuthContext";
import { useSessionGate } from "../context/useSessionGate";
import SessionUnavailable from "../components/SessionUnavailable";
import PortfolioDashboard from "../components/Portfolio/PortfolioDashboard";
import { ExchangeRateNote } from "../components/ProductPrices/controls/CurrencySelector";

export default function PortfolioPage() {
  const { user, loading: authLoading, sessionStatus, refreshSession } = useAuth();

  useSessionGate("/portfolio");

  if (sessionStatus === "unknown") {
    if (authLoading) {
      return (
        <main className="min-h-screen flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--pf-pokeball)]"></div>
        </main>
      );
    }
    return <SessionUnavailable onRetry={refreshSession} />;
  }

  if (sessionStatus === "anonymous" || !user) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-600">
          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--pf-pokeball)]"></div>
          <span>Redirecting…</span>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between mb-5 md:mb-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
              Pokéfin
            </p>
            <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
              My Portfolio
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Track holdings, returns, and allocation across your sealed collection.
            </p>
          </div>

          <div className="self-start sm:self-auto">
            <ExchangeRateNote />
          </div>
        </div>

        {/* Starts afresh, dialogs included, when another account signs in elsewhere. */}
        <PortfolioDashboard key={user.id} />
      </div>
    </main>
  );
}
