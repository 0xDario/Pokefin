"use client";

import { useRef, useState } from "react";
import { usePortfolioData } from "./hooks";
import { deleteHolding } from "../../lib/portfolioApi";
import PortfolioSummaryCard from "./shared/PortfolioSummaryCard";
import PortfolioChart from "./shared/PortfolioChart";
import AllocationChart from "./shared/AllocationChart";
import HoldingsTable from "./cards/HoldingsTable";
import AddHoldingModal from "./cards/AddHoldingModal";
import EditHoldingModal from "./cards/EditHoldingModal";
import ImportHoldingsModal from "./cards/ImportHoldingsModal";
import ConfirmDialog from "../ui/ConfirmDialog";
import type { HoldingWithProduct } from "./types";

interface PortfolioDashboardProps {
  currency?: "USD" | "CAD";
  exchangeRate?: number;
}

/** "Surging Sparks Booster Box (Pokemon Center)", the same parts HoldingCard shows. */
function holdingLabel(holding: HoldingWithProduct): string {
  const product = holding.products;
  const setName = product?.sets?.name || "This product";
  const productType = product?.product_types?.label || product?.product_types?.name || "";
  const variant = product?.variant ? ` (${product.variant})` : "";
  return `${setName}${productType ? ` ${productType}` : ""}${variant}`;
}

export default function PortfolioDashboard({
  currency = "USD",
  exchangeRate = 1.36,
}: PortfolioDashboardProps) {
  const {
    portfolio,
    holdings,
    summary,
    history,
    loading,
    historyLoading,
    historyError,
    retryHistory,
    error,
    timeframe,
    setTimeframe,
    refresh,
    applyHoldingSaved,
    applyHoldingDeleted,
  } = usePortfolioData();

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [editingHolding, setEditingHolding] = useState<HoldingWithProduct | null>(null);
  const [deleteLoading, setDeleteLoading] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<HoldingWithProduct | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Where the focus goes once the deleted row, and its button, are gone.
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const handleEdit = (holding: HoldingWithProduct) => {
    setEditingHolding(holding);
  };

  // HoldingsTable passes only the id; the dialog needs the name.
  const handleDelete = (holdingId: number) => {
    const holding = holdings.find((h) => h.id === holdingId);
    if (!holding) return;
    setDeleteError(null);
    setPendingDelete(holding);
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const holdingId = pendingDelete.id;
    setDeleteLoading(holdingId);
    setDeleteError(null);
    const success = await deleteHolding(holdingId);
    setDeleteLoading(null);
    if (success) {
      applyHoldingDeleted(holdingId);
      setPendingDelete(null);
    } else {
      setDeleteError("We couldn't delete this holding. Please try again.");
    }
  };

  const handleImportSuccess = () => {
    refresh();
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[var(--pf-pokeball)] mx-auto mb-4"></div>
          <p className="text-slate-500">Loading portfolio…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="text-center">
          <svg
            className="w-16 h-16 mx-auto text-rose-400 mb-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
          <p className="text-rose-700 mb-4">{error}</p>
          <button
            onClick={refresh}
            className="px-4 py-2 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white rounded-lg"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Actions. app/portfolio/page.tsx owns the page's only <h1> and tagline. */}
      <div className="flex items-center justify-end gap-2">
        <button
          onClick={() => setIsImportModalOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-50 font-medium rounded-lg transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          Import
        </button>
        <button
          ref={addButtonRef}
          onClick={() => setIsAddModalOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium rounded-lg transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add Holding
        </button>
      </div>

      {/* Summary + Allocation Row */}
      <div className="flex flex-col lg:flex-row gap-6">
        <div className="lg:w-2/3">
          <PortfolioSummaryCard
            summary={summary}
            currency={currency}
            exchangeRate={exchangeRate}
          />
        </div>
        <div className="lg:w-1/3">
          <AllocationChart
            holdings={holdings}
            groupBy="set"
            currency={currency}
            exchangeRate={exchangeRate}
          />
        </div>
      </div>

      {/* Portfolio Chart */}
      <PortfolioChart
        data={history}
        timeframe={timeframe}
        onTimeframeChange={setTimeframe}
        currency={currency}
        exchangeRate={exchangeRate}
        loading={historyLoading}
        error={historyError}
        onRetry={retryHistory}
      />

      {/* Holdings Table */}
      <HoldingsTable
        holdings={holdings}
        currency={currency}
        exchangeRate={exchangeRate}
        onEdit={handleEdit}
        onDelete={handleDelete}
      />

      {/* Add Modal: mounted only while open, so every open starts with a
          fresh form, a fresh idempotency key and today's date computed in
          the browser (never during SSR). */}
      {portfolio && isAddModalOpen && (
        <AddHoldingModal
          isOpen
          onClose={() => setIsAddModalOpen(false)}
          onSuccess={applyHoldingSaved}
        />
      )}

      {/* Edit Modal: mounted per edit and keyed by holding, so the form is
          seeded from the holding on mount (no populate effect). */}
      {editingHolding && (
        <EditHoldingModal
          key={editingHolding.id}
          holding={editingHolding}
          isOpen
          onClose={() => setEditingHolding(null)}
          onSuccess={applyHoldingSaved}
        />
      )}

      {/* Import Modal */}
      {portfolio && (
        <ImportHoldingsModal
          isOpen={isImportModalOpen}
          onClose={() => setIsImportModalOpen(false)}
          onSuccess={handleImportSuccess}
        />
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this holding?"
          confirmLabel="Delete holding"
          busyLabel="Deleting…"
          tone="danger"
          busy={deleteLoading === pendingDelete.id}
          error={deleteError}
          fallbackFocusRef={addButtonRef}
          onConfirm={confirmDelete}
          onDismiss={() => {
            setPendingDelete(null);
            setDeleteError(null);
          }}
        >
          <p>
            {holdingLabel(pendingDelete)} will be removed from your portfolio. This
            cannot be undone.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
