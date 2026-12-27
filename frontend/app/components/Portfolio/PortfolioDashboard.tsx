"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePortfolioData } from "./hooks";
import { clearImportRun, type ImportRun } from "../../lib/importRun";
import { purchaseName } from "../../lib/portfolio";
import { dropUnsavedChange, type UnsavedChange } from "../../lib/portfolioMemory";
import PortfolioSummaryCard from "./shared/PortfolioSummaryCard";
import PortfolioChart from "./shared/PortfolioChart";
import AllocationChart from "./shared/AllocationChart";
import PageNotice, { NOTICE_BUTTON } from "./shared/PageNotice";
import StickyNotices from "./shared/StickyNotices";
import HoldingsTable from "./cards/HoldingsTable";
import AddHoldingModal from "./cards/AddHoldingModal";
import EditHoldingModal from "./cards/EditHoldingModal";
import ImportHoldingsModal from "./cards/ImportHoldingsModal";
import { LeftImportNotice } from "./cards/import/ImportNotice";
import { isAlreadySaved, onTopOf } from "./cards/holdingForm";
import UnsavedNotice from "./cards/UnsavedNotice";
import ConfirmDialog from "../ui/ConfirmDialog";
import type { HoldingWithProduct } from "./types";

/** A button on a holding's card, while that holding is in the list. */
const cardButton = (card: Element | null | undefined, title: "Edit" | "Delete") =>
  card?.querySelector<HTMLElement>(`button[title="${title}"]`) ?? null;

/** Null when it no longer matters: the holding is deleted, or has the changes by now. */
function asOfNow(change: UnsavedChange, holdings: HoldingWithProduct[]): UnsavedChange | null {
  if (change.kind === "add" || (change.kind === "edit" && change.reason === "gone")) return change;
  const holding = holdings.find((h) => h.id === change.holding.id);
  if (!holding) return null;
  if (change.kind === "delete") return { ...change, holding };
  const edit = { ...change, ...onTopOf(change, holding) };
  // The very object that was edited has not been loaded since, and says nothing.
  return holding !== change.holding && isAlreadySaved(edit) ? null : edit;
}

const LOADING = (
  <div className="min-h-[60vh] flex items-center justify-center">
    <div className="text-center">
      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[var(--pf-pokeball)] mx-auto mb-4"></div>
      <p className="text-slate-500">Loading portfolio…</p>
    </div>
  </div>
);

export default function PortfolioDashboard() {
  const {
    portfolio,
    holdings,
    view,
    summary,
    history,
    loading,
    loadingImported,
    historyLoading,
    historyError,
    retryHistory,
    error,
    outdated,
    busy,
    refreshing,
    timeframe,
    setTimeframe,
    sort,
    setSort,
    refresh,
    addHolding,
    updateHolding,
    deleteHolding,
    unsaved,
    importHoldings,
    importRun,
  } = usePortfolioData();

  // `unsaved`: opened again from the notice about a failed attempt.
  const [adding, setAdding] = useState<{ unsaved?: Extract<UnsavedChange, { kind: "add" }> } | null>(null);
  // "behind": the dialog was closed while the import ran.
  const [importDialog, setImportDialog] = useState<"closed" | "open" | "behind">("closed");
  const [editing, setEditing] = useState<{
    holding: HoldingWithProduct;
    unsaved?: Extract<UnsavedChange, { kind: "edit" }>;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<HoldingWithProduct | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Closes by itself once the holding is gone, whichever way we learn of it.
  const deleting = pendingDelete && holdings.find((h) => h.id === pendingDelete.id);
  const notSaved = unsaved.flatMap((change) => asOfNow(change, holdings) ?? []);
  // For good: another tab or device can still change the holding again.
  useEffect(() => {
    if (!portfolio) return;
    for (const change of unsaved) if (!asOfNow(change, holdings)) dropUnsavedChange(change.id);
  }, [portfolio, unsaved, holdings]);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Where the focus goes once the deleted holding, and its button, are gone.
  const afterDeleteRef = useRef<HTMLElement>(null);

  // The page can be left while a holding is being deleted.
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // An import from before the visitor left this page, or from before the session
  // ended. Its dialog is gone.
  const leftImport = importDialog === "closed" ? importRun : null;
  // Another one next to it would add the rows that it has yet to save twice.
  const isLeftImportRunning = leftImport !== null && leftImport.end === null;
  const leftImportAtOpen = useRef<ImportRun | null>(null);

  const closeImport = () => {
    setImportDialog("closed");
    // Seen, unless the dialog was opened and closed without an import.
    if (importRun && (importDialog === "closed" || importRun !== leftImportAtOpen.current)) {
      clearImportRun(importRun.userId);
    }
    // Gives the focus back when the pressed button was part of the notice.
    if (importDialog !== "open") importButtonRef.current?.focus();
  };
  const showImport = () => {
    if (importDialog === "closed") leftImportAtOpen.current = importRun;
    // The dialog returns the focus here. The notice will be gone by then.
    importButtonRef.current?.focus();
    setImportDialog("open");
  };

  const handleDelete = (holding: HoldingWithProduct) => {
    // The holding next to it, so that the visitor stays at this place in the list.
    const card = document.getElementById(`holding-${holding.id}`);
    afterDeleteRef.current =
      cardButton(card?.nextElementSibling ?? card?.previousElementSibling, "Edit") ?? addButtonRef.current;
    setDeleteError(null);
    setPendingDelete(holding);
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    const problem = await deleteHolding(deleting.id, () =>
      isMounted.current ? null : { kind: "delete", holding: deleting }
    );
    setIsDeleting(false);
    if (problem) setDeleteError(problem);
    else setPendingDelete(null);
  };

  const openUnsaved = (change: UnsavedChange) => {
    // The dialog returns the focus to the holding that it is about. The notice will be gone by then.
    if (change.kind !== "add") {
      const card = document.getElementById(`holding-${change.holding.id}`);
      cardButton(card, change.kind === "edit" ? "Edit" : "Delete")?.focus({ preventScroll: true });
    }
    const listTop = () => listRef.current?.getBoundingClientRect().top ?? 0;
    const before = listTop();
    flushSync(() => {
      dropUnsavedChange(change.id);
      if (change.kind === "add") setAdding({ unsaved: change });
      else if (change.kind === "edit") setEditing({ holding: change.holding, unsaved: change });
      else handleDelete(change.holding);
    });
    // The list moves up by the height of the notice. Browsers make up for that
    // themselves, but not while a dialog opens.
    const moved = listTop() - before;
    if (moved !== 0) window.scrollBy(0, moved);
  };

  if (loading) return LOADING;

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
      <div className="flex items-center justify-end gap-2 print:hidden">
        <button
          ref={importButtonRef}
          onClick={showImport}
          disabled={isLeftImportRunning}
          className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-50 font-medium rounded-lg transition-colors disabled:opacity-50"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          Import
        </button>
        <button
          ref={addButtonRef}
          onClick={() => setAdding({})}
          className="inline-flex items-center gap-2 px-4 py-2 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium rounded-lg transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add Holding
        </button>
      </div>

      {(outdated || summary.unavailable_prices_count > 0) && (
        <PageNotice
          focusNext={importButtonRef}
          text={
            outdated
              ? busy
                ? "Too many requests, so this page may be out of date. Please wait a minute and try again."
                : "We couldn't refresh your holdings, so this page may be out of date."
              : summary.unavailable_prices_count === summary.holdings_count
                ? "Current prices could not be loaded, so values and gains are missing."
                : "Some current prices could not be loaded, so some values are missing."
          }
        >
          {/* Not disabled while it loads: that would drop the keyboard focus. */}
          <button
            type="button"
            onClick={() => !refreshing && refresh()}
            aria-disabled={refreshing}
            className={NOTICE_BUTTON}
          >
            {refreshing ? "Loading…" : "Try Again"}
          </button>
        </PageNotice>
      )}

      {/* Stays in sight: the visitor may be far down the list, where they pressed Edit. */}
      {notSaved.length > 0 && (
        <StickyNotices>
          {notSaved.map((change) => (
            <UnsavedNotice
              key={change.id}
              change={change}
              onOpen={() => openUnsaved(change)}
              onClose={() => dropUnsavedChange(change.id)}
              focusNext={addButtonRef}
            />
          ))}
        </StickyNotices>
      )}

      {leftImport && <LeftImportNotice run={leftImport} onClose={closeImport} />}

      {/* Import: mounted only while open, like the Add Modal, or while an import
          goes on behind the page. Here, because its notice belongs on top. */}
      {portfolio && importDialog !== "closed" && (
        <ImportHoldingsModal
          isOpen={importDialog === "open"}
          onHide={() => setImportDialog("behind")}
          onShow={showImport}
          onClose={closeImport}
          holdings={holdings}
          outdated={outdated}
          refresh={refresh}
          onImport={importHoldings}
        />
      )}

      {/* Without the holdings that were just imported, an empty portfolio would be a lie. */}
      {loadingImported && holdings.length === 0 ? (
        LOADING
      ) : (
        <>
          {/* Summary + Allocation Row */}
          <div className="flex flex-col lg:flex-row gap-6">
            <div className="lg:w-2/3">
              <PortfolioSummaryCard summary={summary} />
            </div>
            <div className="lg:w-1/3 print:break-inside-avoid">
              <AllocationChart holdings={holdings} view={view} groupBy="set" />
            </div>
          </div>

          {/* Portfolio Chart */}
          <PortfolioChart
            data={history}
            timeframe={timeframe}
            onTimeframeChange={setTimeframe}
            loading={historyLoading}
            view={view}
            summary={summary}
            error={historyError}
            onRetry={retryHistory}
          />

          {/* Holdings Table */}
          <div ref={listRef}>
            <HoldingsTable
              holdings={holdings}
              view={view}
              sort={sort}
              onSortChange={setSort}
              onEdit={(holding) => setEditing({ holding })}
              onDelete={handleDelete}
            />
          </div>
        </>
      )}

      {/* Add Modal: mounted only while open, so every open starts with a
          fresh form, a fresh idempotency key and today's date computed in
          the browser (never during SSR). */}
      {portfolio && adding && (
        <AddHoldingModal
          isOpen
          onClose={() => setAdding(null)}
          onAdd={addHolding}
          unsaved={adding.unsaved}
          view={view}
        />
      )}

      {/* Edit Modal: mounted per edit and keyed by holding, so the form is
          seeded from the holding on mount (no populate effect). */}
      {editing && (
        <EditHoldingModal
          key={editing.holding.id}
          holding={editing.holding}
          unsaved={editing.unsaved}
          isOpen
          onClose={() => setEditing(null)}
          onSave={updateHolding}
          view={view}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete this holding?"
          confirmLabel="Delete holding"
          busyLabel="Deleting…"
          tone="danger"
          busy={isDeleting}
          error={deleteError}
          fallbackFocusRef={afterDeleteRef}
          onConfirm={confirmDelete}
          onDismiss={() => {
            setPendingDelete(null);
            setDeleteError(null);
          }}
        >
          <p>
            {`${purchaseName(deleting)}, will be removed from your portfolio. This cannot be undone.`}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
