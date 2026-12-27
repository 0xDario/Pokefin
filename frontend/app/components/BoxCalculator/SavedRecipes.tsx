"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { formatInteger, formatMoney } from "../../lib/format";
import type { BoxRecipe } from "./types";

interface SavedRecipesProps {
  recipes: BoxRecipe[];
  /** Older recipes that are not in `recipes` yet. */
  remaining: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  openId: number | undefined;
  onOpen: (recipe: BoxRecipe) => void;
  onDelete: (recipe: BoxRecipe) => void;
  onLoadMore: () => void;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  /** Always on the page, so it can take the focus of a row that was deleted. */
  focusRef: RefObject<HTMLDivElement | null>;
}

export default function SavedRecipes({
  recipes,
  remaining,
  loading,
  failed,
  onRetry,
  openId,
  onOpen,
  onDelete,
  onLoadMore,
  loadingMore,
  loadMoreFailed,
  focusRef,
}: SavedRecipesProps) {
  const [open, setOpen] = useState(false);
  const total = recipes.length + remaining;
  const listRef = useRef<HTMLUListElement>(null);

  // "Load more" goes away with the last page. The first recipe that it brought
  // then takes its focus.
  const lengthBefore = useRef<number | null>(null);
  useEffect(() => {
    const before = lengthBefore.current;
    if (before === null || recipes.length <= before) return;
    lengthBefore.current = null;
    if (document.activeElement !== document.body) return;
    listRef.current?.children[before]?.querySelector("button")?.focus({ preventScroll: true });
  }, [recipes.length]);

  return (
    <div ref={focusRef} tabIndex={-1} role="group" aria-label="Saved recipes" className="min-h-10 text-sm focus:outline-hidden sm:min-h-5">
      {loading && <p className="text-slate-500">Loading saved recipes…</p>}
      {failed && (
        <p role="alert" className="text-rose-600">
          Could not load your saved recipes.{" "}
          <button
            type="button"
            onClick={() => {
              onRetry();
              // This button goes away with the error.
              focusRef.current?.focus();
            }}
            className="underline"
          >
            Try again
          </button>
        </p>
      )}
      {!loading && !failed && total === 0 && (
        <p className="text-slate-500">You have no saved recipes yet.</p>
      )}
      {total > 0 && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="text-[var(--pf-pokeblue)] hover:underline"
        >
          {`${open ? "Hide" : "Show"} saved recipes (${formatInteger(total)})`}
        </button>
      )}
      {total > 0 && open && (
        <div className="mt-3 max-h-72 overflow-y-auto">
          <ul ref={listRef} className="space-y-2">
            {recipes.map((recipe) => (
              <li
                key={recipe.id}
                className={`flex items-center rounded-lg border transition-colors ${
                  openId === recipe.id
                    ? "border-[var(--pf-pokeblue)] bg-blue-50"
                    : "border-slate-200 hover:bg-slate-50"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onOpen(recipe)}
                  aria-current={openId === recipe.id ? "true" : undefined}
                  className="min-w-0 flex-1 rounded-lg p-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--pf-pokeblue)]"
                >
                  <span className="mr-2 break-words font-medium text-slate-900">{recipe.name}</span>
                  <span className="text-xs text-slate-600">
                    {`${recipe.packs.length} pack ${recipe.packs.length === 1 ? "type" : "types"} · ${formatMoney(
                      recipe.retailPrice,
                      recipe.currency
                    )}${recipe.shareCode ? " · Shared" : ""}`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(recipe)}
                  className="mr-1 shrink-0 rounded p-2.5 text-slate-500 hover:text-[var(--pf-loss)]"
                  title="Delete recipe"
                  aria-label={`Delete recipe ${recipe.name}`}
                >
                  <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
          {remaining > 0 && (
            <div className="py-3 text-center">
              {loadMoreFailed && (
                <p role="alert" className="mb-2 text-rose-600">
                  Could not load more recipes. Please try again.
                </p>
              )}
              <button
                type="button"
                // Not disabled while it loads: that would drop the keyboard focus.
                onClick={() => {
                  lengthBefore.current = recipes.length;
                  onLoadMore();
                }}
                aria-busy={loadingMore}
                className="rounded-lg bg-slate-100 px-4 py-2 font-medium text-slate-700 transition-colors hover:bg-slate-200"
              >
                {loadingMore ? "Loading…" : `Load more (${formatInteger(remaining)} left)`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
