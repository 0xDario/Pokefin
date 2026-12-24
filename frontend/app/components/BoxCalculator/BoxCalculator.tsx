"use client";

import { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { useCurrency } from "../../context/CurrencyContext";
import { useBoosterPackPrices } from "./hooks/useBoosterBoxPrices";
import { useBoxRecipes } from "./hooks/useBoxRecipes";
import CurrencySelector from "../ProductPrices/controls/CurrencySelector";
import ConfirmDialog from "../ui/ConfirmDialog";
import { useFocusAfterBusy } from "../ui/useFocusAfterBusy";
import type { BoosterPackData } from "./boosterPackData";
import { PackEntry, BoxRecipe } from "./types";
import { calculateNav } from "./nav";
import { convertAmount, convertUsd, formatUsd, type Currency } from "../../lib/currency";
import { CURRENCY_SYMBOL, formatInteger, formatMoney } from "../../lib/format";
import { logCaughtError } from "../../lib/logger";
import { BOX_RECIPES_LIST_LIMIT } from "../../lib/boxRecipes";
import {
  PRICE_MAX,
  RECIPE_NAME_MAX_LEN,
  RECIPE_PACKS_MAX,
  isFiniteInRange,
} from "../../lib/validation";

const SHARING_FAILED_MESSAGE = "Could not update sharing. Please try again.";

type ShareStatus = "idle" | "working" | "error";

/** Clear a sharing error, but not a request that is still running. */
const keepWorking = (status: ShareStatus): ShareStatus =>
  status === "working" ? status : "idle";

/** Format a value already expressed in `currency`; never converts. */
function formatInCurrency(value: number, currency: Currency): string {
  return formatMoney(value, currency);
}

/** An amount as the visitor typed it, or as the recipe was saved. */
type TypedAmount = { amount: number; currency: Currency };

const NO_AMOUNT: TypedAmount = { amount: 0, currency: "CAD" };

type BoxCalculatorProps = {
  /** Built on the server by box-calculator/page.tsx. Absent: fetched in the browser. */
  initialPackData?: BoosterPackData;
};

export default function BoxCalculator({ initialPackData }: BoxCalculatorProps = {}) {
  const { user } = useAuth();
  const searchParams = useSearchParams();
  const { sets, loading: pricesLoading, getPackPrice } = useBoosterPackPrices(initialPackData);
  const { currency: displayCurrency, setCurrency, exchangeRate } = useCurrency();

  const setNameMap = useMemo(
    () => new Map(sets.map((s) => [s.id, s.name])),
    [sets]
  );

  const {
    savedRecipes,
    recipesLoading,
    recipesError,
    reloadRecipes,
    saveRecipe,
    setRecipeSharing,
    deleteRecipe,
    loadSharedRecipe,
  } = useBoxRecipes(setNameMap);

  // Recipe state
  const [recipeName, setRecipeName] = useState("My Collection Box");
  const [packs, setPacks] = useState<PackEntry[]>([]);
  // Kept as typed. A switch only changes what is shown, so switching back
  // gives the typed amount again and not one that was rounded twice.
  const [typedPromo, setTypedPromo] = useState(NO_AMOUNT);
  const [typedRetail, setTypedRetail] = useState(NO_AMOUNT);
  // The currency the two amounts are shown in, whatever the site currency
  // becomes. null, until there are amounts: the page follows the site currency.
  const [amountsCurrency, setAmountsCurrency] = useState<Currency | null>(null);
  const selectedCurrency = amountsCurrency ?? displayCurrency;
  // Never null here: handleCurrencyChange does not switch without a rate.
  const shown = ({ amount, currency }: TypedAmount) =>
    convertAmount(amount, currency, selectedCurrency, exchangeRate) ?? 0;
  const promoValue = shown(typedPromo);
  const retailPrice = shown(typedRetail);
  const convertPrice = useCallback(
    (usd: number) => convertUsd(usd, selectedCurrency, exchangeRate),
    [selectedCurrency, exchangeRate]
  );
  const formatPrice = (usd: number | null) => formatUsd(usd, selectedCurrency, exchangeRate);
  const [currentRecipeId, setCurrentRecipeId] = useState<number | undefined>();
  const [currentShareCode, setCurrentShareCode] = useState<string | null>(null);

  // Add-pack form state
  const [selectedSetId, setSelectedSetId] = useState<number | "">("");
  const [packQuantity, setPackQuantity] = useState(1);

  // UI state
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmStopSharing, setConfirmStopSharing] = useState(false);
  // Replaces "Stop sharing" once sharing has stopped, and takes its focus.
  const makeShareableRef = useRef<HTMLButtonElement>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [shareStatus, setShareStatus] = useState<ShareStatus>("idle");
  const [sharedLinkMissing, setSharedLinkMissing] = useState(false);
  const [showSavedRecipes, setShowSavedRecipes] = useState(false);
  const fieldId = useId();

  // Saved recipes are fetched inside useBoxRecipes, once per signed-in user.

  // Bumped whenever the form switches to another recipe. A save or sharing
  // request that answers after that must not touch the new form.
  const formGeneration = useRef(0);
  // The open recipe's id, readable after an await.
  const openRecipeId = useRef(currentRecipeId);
  useEffect(() => {
    openRecipeId.current = currentRecipeId;
  }, [currentRecipeId]);

  const loadRecipeIntoState = useCallback(
    (recipe: BoxRecipe) => {
      formGeneration.current += 1;
      setRecipeName(recipe.name);
      setPacks(recipe.packs);
      setTypedPromo({ amount: recipe.promoValue, currency: recipe.currency });
      setTypedRetail({ amount: recipe.retailPrice, currency: recipe.currency });
      setCurrentRecipeId(recipe.id);
      setCurrentShareCode(recipe.shareCode ?? null);
      setCopyState("idle");
      setShareStatus(keepWorking);
      setSaveError(null);
      // Retail and promo were typed in the recipe's currency. Show them in
      // it rather than reinterpreting them in the current one (review F059).
      setAmountsCurrency(recipe.currency);
    },
    []
  );

  // Latest pack count, readable from the async shared-recipe callback.
  const packsCountRef = useRef(0);
  useEffect(() => {
    packsCountRef.current = packs.length;
  }, [packs]);

  // Load a shared recipe from ?recipe=<code> once the set names are known.
  const sharedCode = searchParams.get("recipe");
  const setsReady = setNameMap.size > 0;
  useEffect(() => {
    if (!sharedCode || !setsReady) return;
    let cancelled = false;
    loadSharedRecipe(sharedCode).then((recipe) => {
      if (cancelled) return;
      if (!recipe) {
        setSharedLinkMissing(true);
        return;
      }
      // Do not overwrite a recipe the visitor already started while the
      // RPC was in flight (review F116).
      if (packsCountRef.current > 0) return;
      loadRecipeIntoState(recipe);
    });
    return () => {
      cancelled = true;
    };
  }, [sharedCode, setsReady, loadSharedRecipe, loadRecipeIntoState]);

  const handleRetailPriceChange = (value: number) => {
    setTypedRetail({ amount: value, currency: selectedCurrency });
    setAmountsCurrency(selectedCurrency);
  };

  const handlePromoValueChange = (value: number) => {
    setTypedPromo({ amount: value, currency: selectedCurrency });
    setAmountsCurrency(selectedCurrency);
  };

  // Typed amounts are shown converted, not relabelled: 50 US$ is not 50 C$.
  // Without a rate they stay as they are, which is said below the switch.
  const handleCurrencyChange = (next: Currency) => {
    setCurrency(next);
    if (typedRetail.amount === 0 && typedPromo.amount === 0) {
      setAmountsCurrency(null);
    } else if (next !== selectedCurrency && exchangeRate !== null) {
      setAmountsCurrency(next);
    }
  };

  const handleAddPack = useCallback(() => {
    if (selectedSetId === "" || packQuantity < 1) return;
    const set = sets.find((s) => s.id === selectedSetId);
    if (!set) return;

    // Check if this set is already in the list
    const existing = packs.find((p) => p.setId === selectedSetId);
    if (existing) {
      setPacks((prev) =>
        prev.map((p) =>
          p.setId === selectedSetId
            ? { ...p, quantity: p.quantity + packQuantity }
            : p
        )
      );
    } else {
      setPacks((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          setId: set.id,
          setName: set.name,
          quantity: packQuantity,
        },
      ]);
    }

    setSelectedSetId("");
    setPackQuantity(1);
  }, [selectedSetId, packQuantity, sets, packs]);

  const handleRemovePack = useCallback((id: string) => {
    setPacks((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const handleUpdatePackQuantity = useCallback((id: string, quantity: number) => {
    if (quantity < 1) return;
    setPacks((prev) => prev.map((p) => (p.id === id ? { ...p, quantity } : p)));
  }, []);

  // One save or sharing change at a time: overlapping answers for the same
  // recipe could replace a new share code with an old one.
  const busy = saveStatus === "saving" || shareStatus === "working";
  useFocusAfterBusy(busy);

  const handleSave = async () => {
    if (!user) return;
    setSaveError(null);

    const trimmedName = recipeName.trim();
    if (trimmedName.length < 1 || trimmedName.length > RECIPE_NAME_MAX_LEN) {
      setSaveStatus("idle");
      setSaveError(`Give your recipe a name of 1 to ${RECIPE_NAME_MAX_LEN} characters.`);
      return;
    }
    if (!isFiniteInRange(retailPrice, 0, PRICE_MAX)) {
      setSaveStatus("idle");
      setSaveError(`Enter a retail price between 0 and ${formatInteger(PRICE_MAX)}.`);
      return;
    }
    if (!isFiniteInRange(promoValue, 0, PRICE_MAX)) {
      setSaveStatus("idle");
      setSaveError(`Enter a promo value between 0 and ${formatInteger(PRICE_MAX)}.`);
      return;
    }
    if (packs.length === 0 || packs.length > RECIPE_PACKS_MAX) {
      setSaveStatus("idle");
      setSaveError(`A recipe needs 1 to ${RECIPE_PACKS_MAX} pack types.`);
      return;
    }

    setSaveStatus("saving");

    // No isPublic here: saving never changes whether a recipe is shared
    // (review F055). Sharing has its own control below.
    const recipe: BoxRecipe = {
      id: currentRecipeId,
      name: trimmedName,
      retailPrice,
      promoValue,
      packs,
      currency: selectedCurrency,
    };

    const generation = formGeneration.current;
    const saved = await saveRecipe(recipe);
    if (generation !== formGeneration.current) {
      setSaveStatus("idle");
      return;
    }
    if (saved) {
      setCurrentRecipeId(saved.id);
      setCurrentShareCode(saved.shareCode ?? null);
      setSaveStatus("saved");
    } else {
      setSaveStatus("error");
      setSaveError("We couldn't save this recipe. Please try again.");
    }

    setTimeout(() => setSaveStatus("idle"), 2000);
  };

  const shareUrl = currentShareCode
    ? `${typeof window === "undefined" ? "" : window.location.origin}/box-calculator?recipe=${currentShareCode}`
    : null;

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      // navigator.clipboard is undefined outside secure contexts; that
      // TypeError lands in the catch too.
      await navigator.clipboard.writeText(shareUrl);
      setCopyState("copied");
      setTimeout(() => setCopyState("idle"), 2000);
    } catch (error) {
      // Report failure and show the link for manual copying (review F116).
      logCaughtError("share_link_copy_failed", error);
      setCopyState("failed");
    }
  };

  const handleSetSharing = async (makePublic: boolean) => {
    if (currentRecipeId === undefined) return;
    setShareStatus("working");
    const generation = formGeneration.current;
    const updated = await setRecipeSharing(currentRecipeId, makePublic);
    if (generation !== formGeneration.current) {
      setShareStatus("idle");
      setConfirmStopSharing(false);
      return;
    }
    if (updated) {
      setConfirmStopSharing(false);
      setCurrentShareCode(updated.shareCode ?? null);
      setCopyState("idle");
      setShareStatus("idle");
    } else {
      setShareStatus("error");
    }
  };

  const handleNewRecipe = () => {
    formGeneration.current += 1;
    setRecipeName("My Collection Box");
    setPacks([]);
    setTypedPromo(NO_AMOUNT);
    setTypedRetail(NO_AMOUNT);
    setAmountsCurrency(null);
    setCurrentRecipeId(undefined);
    setCurrentShareCode(null);
    setCopyState("idle");
    setShareStatus(keepWorking);
    setSaveError(null);
  };

  const handleDeleteRecipe = async (recipeId: number) => {
    const deleted = await deleteRecipe(recipeId);
    if (deleted && openRecipeId.current === recipeId) handleNewRecipe();
  };

  const navResult = useMemo(
    () => calculateNav(packs, promoValue, retailPrice, getPackPrice, convertPrice),
    [packs, promoValue, retailPrice, getPackPrice, convertPrice]
  );

  // calculateNav refuses to value a recipe containing an unpriced pack. Say so,
  // otherwise the results panel just silently fails to appear.
  const unpricedPacks = useMemo(
    () => packs.filter((pack) => getPackPrice(pack.setId) === null),
    [packs, getPackPrice]
  );

  if (pricesLoading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="bg-white rounded-xl shadow-sm p-6 animate-pulse">
          <div className="h-6 bg-slate-200 rounded w-48 mb-4" />
          <div className="h-10 bg-slate-200 rounded mb-3" />
          <div className="h-10 bg-slate-200 rounded mb-3" />
          <div className="h-10 bg-slate-200 rounded" />
        </div>
      </div>
    );
  }

  const currencySymbol = CURRENCY_SYMBOL[selectedCurrency];

  // Format a value that is already in the display currency (no conversion needed)
  const fmtPrice = (value: number) => formatInCurrency(value, selectedCurrency);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Currency Selector */}
      <div>
        <CurrencySelector value={selectedCurrency} onChange={handleCurrencyChange} />
        {selectedCurrency === "CAD" && exchangeRate === null && (
          <p role="status" className="mt-2 text-xs font-medium text-amber-800">
            We could not get the exchange rate. The amounts below are in CAD, so pack prices and
            the result will show when the rate is back.
          </p>
        )}
      </div>

      {/* Recipe Name + Actions */}
      <div className="bg-white rounded-xl shadow-sm p-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-4">
          <input
            type="text"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            className="min-w-0 flex-1 text-lg font-semibold bg-transparent border-b-2 border-transparent hover:border-slate-300 focus:border-[var(--pf-pokeblue)] outline-none py-1 text-slate-900 transition-colors"
            aria-label="Recipe name"
            placeholder="Recipe name…"
          />
          <div className="flex flex-wrap items-center gap-2">
            {user && (
              <button
                onClick={handleSave}
                disabled={busy || packs.length === 0}
                className="px-4 py-2 text-sm font-medium bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] disabled:bg-slate-400 text-white rounded-lg transition-colors"
              >
                {saveStatus === "saving"
                  ? "Saving…"
                  : saveStatus === "saved"
                  ? "Saved!"
                  : saveStatus === "error"
                  ? "Save failed"
                  : currentRecipeId
                  ? "Update"
                  : "Save"}
              </button>
            )}
            {user && currentRecipeId !== undefined && !currentShareCode && (
              <button
                ref={makeShareableRef}
                onClick={() => handleSetSharing(true)}
                disabled={busy}
                title="Anyone with the link can view the last saved version of this recipe"
                className="px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg transition-colors"
              >
                {shareStatus === "working" ? "Sharing…" : "Make shareable"}
              </button>
            )}
            {user && currentShareCode && (
              <>
                <button
                  onClick={handleCopyShareLink}
                  className="px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
                >
                  {copyState === "copied" ? "Copied!" : "Copy share link"}
                </button>
                <button
                  onClick={() => {
                    setShareStatus(keepWorking);
                    setConfirmStopSharing(true);
                  }}
                  disabled={busy}
                  className="px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg transition-colors"
                >
                  Stop sharing
                </button>
              </>
            )}
            <button
              onClick={handleNewRecipe}
              className="px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors"
            >
              New
            </button>
          </div>
        </div>

        {saveError && (
          <p role="alert" className="text-sm text-rose-600 mb-2">
            {saveError}
          </p>
        )}
        {shareStatus === "error" && !confirmStopSharing && (
          <p role="alert" className="text-sm text-rose-600 mb-2">
            {SHARING_FAILED_MESSAGE}
          </p>
        )}
        {copyState === "failed" && shareUrl && (
          <div className="mb-2">
            <label htmlFor="box-share-url" className="block text-sm text-slate-600 mb-1">
              Copying failed. Copy the link manually:
            </label>
            <input
              id="box-share-url"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-slate-900 text-sm"
            />
          </div>
        )}
        {sharedLinkMissing && (
          <p role="status" className="text-sm text-slate-600 mb-2">
            This shared recipe link is invalid or is no longer shared.
          </p>
        )}
        {user && recipesLoading && (
          <p className="text-sm text-slate-500 mb-2">Loading saved recipes…</p>
        )}
        {user && recipesError && (
          <p role="alert" className="text-sm text-rose-600 mb-2">
            Could not load your saved recipes.{" "}
            <button onClick={reloadRecipes} className="underline">
              Try again
            </button>
          </p>
        )}
        {user && savedRecipes.length >= BOX_RECIPES_LIST_LIMIT && (
          <p role="status" className="text-sm text-slate-500 mb-2">
            Showing your {BOX_RECIPES_LIST_LIMIT} most recently updated recipes.
          </p>
        )}

        {/* Saved Recipes Toggle */}
        {user && savedRecipes.length > 0 && (
          <div>
            <button
              onClick={() => setShowSavedRecipes(!showSavedRecipes)}
              className="text-sm text-[var(--pf-pokeblue)] hover:underline mb-2"
            >
              {showSavedRecipes ? "Hide" : "Show"} saved recipes ({savedRecipes.length})
            </button>
            {showSavedRecipes && (
              <div className="mt-2 space-y-2 max-h-48 overflow-y-auto">
                {savedRecipes.map((r) => (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between p-3 rounded-lg border transition-colors cursor-pointer ${
                      currentRecipeId === r.id
                        ? "border-[var(--pf-pokeblue)] bg-blue-50"
                        : "border-slate-200 hover:bg-slate-50"
                    }`}
                    onClick={() => loadRecipeIntoState(r)}
                  >
                    <div>
                      <span className="text-sm font-medium text-slate-900">
                        {r.name}
                      </span>
                      <span className="text-xs text-slate-600 ml-2">
                        {r.packs.length} pack type{r.packs.length !== 1 ? "s" : ""} &middot; {formatInCurrency(r.retailPrice, r.currency)}
                        {r.shareCode ? " · Shared" : ""}
                      </span>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteRecipe(r.id!);
                      }}
                      className="text-slate-500 hover:text-[var(--pf-loss)] p-1.5 rounded"
                      title="Delete recipe"
                      aria-label={`Delete recipe ${r.name}`}
                    >
                      <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add Booster Packs */}
      <div className="bg-white rounded-xl shadow-sm p-5">
        <h2 className="text-base font-semibold text-slate-900 mb-4">
          Booster Packs
        </h2>

        {/* Add pack form */}
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <label htmlFor={`${fieldId}-set`} className="sr-only">
            Booster pack set
          </label>
          <select
            id={`${fieldId}-set`}
            value={selectedSetId}
            onChange={(e) => setSelectedSetId(e.target.value ? Number(e.target.value) : "")}
            className="flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] outline-none"
          >
            <option value="">Select a set…</option>
            {sets.map((s) => {
              const price = getPackPrice(s.id);
              return (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {price ? ` — ${formatPrice(price)}/pack` : " — No price"}
                </option>
              );
            })}
          </select>

          <div className="flex items-center gap-2">
            <label htmlFor={`${fieldId}-qty`} className="text-sm text-slate-600 whitespace-nowrap">Qty:</label>
            <input
              id={`${fieldId}-qty`}
              type="number"
              min={1}
              max={99}
              value={packQuantity}
              onChange={(e) => setPackQuantity(Math.max(1, parseInt(e.target.value) || 1))}
              className="w-20 px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] outline-none"
            />
            <button
              onClick={handleAddPack}
              disabled={selectedSetId === ""}
              className="px-4 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-400 text-white rounded-lg transition-colors whitespace-nowrap"
            >
              Add Packs
            </button>
          </div>
        </div>

        {/* Pack list */}
        {packs.length === 0 ? (
          <p className="text-sm text-slate-500 italic py-4 text-center">
            Add booster packs from the dropdown above to build your recipe.
          </p>
        ) : (
          <div className="space-y-2">
            {packs.map((pack) => {
              const packPrice = getPackPrice(pack.setId);
              // Null, not 0: the row already says "No price data", and a
              // "$0.00" line total beside it would contradict it.
              const totalValue =
                packPrice === null ? null : packPrice * pack.quantity;

              return (
                <div
                  key={pack.id}
                  className="flex flex-col gap-2 p-3 rounded-lg bg-slate-50 border border-slate-200 sm:flex-row sm:items-center sm:gap-3"
                >
                  <div className="min-w-0 sm:flex-1">
                    <span className="text-sm font-medium text-slate-900">
                      {pack.setName}
                    </span>
                    {packPrice ? (
                      <span className="text-xs text-slate-500 ml-2">
                        {formatPrice(packPrice)}/pack
                      </span>
                    ) : (
                      <span className="text-xs text-rose-700 ml-2">No price data</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 sm:gap-3">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleUpdatePackQuantity(pack.id, pack.quantity - 1)}
                        aria-label={`Decrease ${pack.setName} quantity`}
                        disabled={pack.quantity <= 1}
                        className="w-7 h-7 flex items-center justify-center rounded bg-slate-200 hover:bg-slate-300 disabled:opacity-40 text-sm font-bold text-slate-700 transition-colors"
                      >
                        -
                      </button>
                      <span className="w-8 text-center text-sm font-medium text-slate-900">
                        {pack.quantity}
                      </span>
                      <button
                        onClick={() => handleUpdatePackQuantity(pack.id, pack.quantity + 1)}
                        aria-label={`Increase ${pack.setName} quantity`}
                        className="w-7 h-7 flex items-center justify-center rounded bg-slate-200 hover:bg-slate-300 text-sm font-bold text-slate-700 transition-colors"
                      >
                        +
                      </button>
                    </div>
                    <span className="shrink-0 text-sm font-semibold text-slate-900 min-w-20 text-right">
                      {formatPrice(totalValue)}
                    </span>
                    <button
                      onClick={() => handleRemovePack(pack.id)}
                      className="text-slate-500 hover:text-[var(--pf-loss)] -mr-1.5 sm:mr-0 p-1.5 rounded transition-colors"
                      title="Remove"
                      aria-label={`Remove ${pack.setName}`}
                    >
                      <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Promo Value + Retail Price */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white rounded-xl shadow-sm p-5">
          <label htmlFor={`${fieldId}-promo`} className="block text-sm font-medium text-slate-700 mb-2">
            Promo / Extras Value ({selectedCurrency})
          </label>
          <p id={`${fieldId}-promo-hint`} className="text-xs text-slate-500 mb-3">
            Estimated value of promos, coins, stickers, etc.
          </p>
          <div className="relative">
            <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">{currencySymbol}</span>
            <input
              id={`${fieldId}-promo`}
              aria-describedby={`${fieldId}-promo-hint`}
              type="number"
              min={0}
              step={0.01}
              value={promoValue || ""}
              onChange={(e) => handlePromoValueChange(Math.max(0, parseFloat(e.target.value) || 0))}
              placeholder="0.00"
              className={`w-full ${currencySymbol.length > 2 ? "pl-12" : "pl-9"} pr-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] outline-none`}
            />
          </div>
        </div>

        <div className="bg-white rounded-xl shadow-sm p-5">
          <label htmlFor={`${fieldId}-retail`} className="block text-sm font-medium text-slate-700 mb-2">
            Retail / Sticker Price ({selectedCurrency})
          </label>
          <p id={`${fieldId}-retail-hint`} className="text-xs text-slate-500 mb-3">
            The price you&apos;d pay for this collection box.
          </p>
          <div className="relative">
            <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-sm">{currencySymbol}</span>
            <input
              id={`${fieldId}-retail`}
              aria-describedby={`${fieldId}-retail-hint`}
              type="number"
              min={0}
              step={0.01}
              value={retailPrice || ""}
              onChange={(e) => handleRetailPriceChange(Math.max(0, parseFloat(e.target.value) || 0))}
              placeholder="0.00"
              className={`w-full ${currencySymbol.length > 2 ? "pl-12" : "pl-9"} pr-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] outline-none`}
            />
          </div>
        </div>
      </div>

      {!navResult && unpricedPacks.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          <span className="font-medium text-slate-900">
            NAV unavailable
          </span>{" "}
          — no current price for{" "}
          {unpricedPacks.map((pack) => pack.setName).join(", ")}. Valuing{" "}
          {unpricedPacks.length === 1 ? "it" : "them"} at zero would understate
          the box.
        </div>
      )}

      {/* NAV Results */}
      {navResult && (
        <div className="bg-white rounded-xl shadow-sm overflow-hidden">
          {/* Signal Banner */}
          <div
            className={`px-4 min-[375px]:px-5 py-4 ${
              navResult.signal === "buy"
                ? "bg-emerald-50 border-b-2 border-emerald-400"
                : navResult.signal === "hold"
                ? "bg-amber-50 border-b-2 border-amber-400"
                : "bg-rose-50 border-b-2 border-rose-400"
            }`}
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-3">
                <span
                  className={`text-2xl font-bold ${
                    navResult.signal === "buy"
                      ? "text-emerald-700"
                      : navResult.signal === "hold"
                      ? "text-amber-700"
                      : "text-rose-700"
                  }`}
                >
                  {navResult.signal === "buy"
                    ? "Good Deal"
                    : navResult.signal === "hold"
                    ? "Fair Price"
                    : "Overpriced"}
                </span>
                <span
                  className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${
                    navResult.signal === "buy"
                      ? "bg-emerald-200 text-emerald-800"
                      : navResult.signal === "hold"
                      ? "bg-amber-200 text-amber-800"
                      : "bg-rose-200 text-rose-800"
                  }`}
                >
                  {navResult.premiumDiscount < 0
                    ? `${Math.abs(navResult.premiumDiscountPercent).toFixed(1)}% below NAV`
                    : navResult.premiumDiscount > 0
                    ? `${navResult.premiumDiscountPercent.toFixed(1)}% above NAV`
                    : "At NAV"}
                </span>
              </div>
            </div>
          </div>

          {/* Breakdown */}
          <div className="p-4 min-[375px]:p-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-2 gap-y-4 sm:gap-4 mb-6">
              <div>
                <span className="block text-xs text-slate-500 uppercase tracking-wide mb-1">
                  Pack Value
                </span>
                <span className="text-base min-[375px]:text-lg font-bold text-slate-900">
                  {fmtPrice(navResult.totalPackValue)}
                </span>
              </div>
              <div>
                <span className="block text-xs text-slate-500 uppercase tracking-wide mb-1">
                  Promo Value
                </span>
                <span className="text-base min-[375px]:text-lg font-bold text-slate-900">
                  {fmtPrice(navResult.promoValue)}
                </span>
              </div>
              <div>
                <span className="block text-xs text-slate-500 uppercase tracking-wide mb-1">
                  NAV
                </span>
                <span className="text-base min-[375px]:text-lg font-bold text-[var(--pf-pokeblue)]">
                  {fmtPrice(navResult.nav)}
                </span>
              </div>
              <div>
                <span className="block text-xs text-slate-500 uppercase tracking-wide mb-1">
                  Retail Price
                </span>
                <span className="text-base min-[375px]:text-lg font-bold text-slate-900">
                  {fmtPrice(navResult.retailPrice)}
                </span>
              </div>
            </div>

            {/* Pack breakdown table */}
            <h3 className="text-sm font-semibold text-slate-700 mb-3">
              Pack-by-Pack Breakdown
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-[375px]:text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500 uppercase tracking-wide">
                    <th className="pb-2 pr-1.5 sm:pr-4">Set</th>
                    <th className="pb-2 pr-1.5 sm:pr-4 text-right">Per Pack</th>
                    <th className="pb-2 pr-1.5 sm:pr-4 text-right">Qty</th>
                    <th className="pb-2 text-right">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {navResult.packBreakdown.map((row, i) => (
                    <tr key={i}>
                      <td className="py-2 pr-1.5 sm:pr-4 font-medium text-slate-900">
                        {row.setName}
                      </td>
                      <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">
                        {row.perPackPrice > 0 ? fmtPrice(row.perPackPrice) : "—"}
                      </td>
                      <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">
                        {row.quantity}
                      </td>
                      <td className="py-2 text-right font-semibold text-slate-900">
                        {fmtPrice(row.totalValue)}
                      </td>
                    </tr>
                  ))}
                  {navResult.promoValue > 0 && (
                    <tr>
                      <td className="py-2 pr-1.5 sm:pr-4 font-medium text-slate-900">
                        Promos / Extras
                      </td>
                      <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">—</td>
                      <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">—</td>
                      <td className="py-2 text-right font-semibold text-slate-900">
                        {fmtPrice(navResult.promoValue)}
                      </td>
                    </tr>
                  )}
                </tbody>
                {/* A total also uses the Qty column: beside three label columns, a
                    large amount would widen the table past a phone's screen. */}
                <tfoot>
                  <tr className="border-t-2 border-slate-200">
                    <td className="pt-3 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                      Total NAV
                    </td>
                    <td colSpan={2} className="pt-3 text-right font-bold text-[var(--pf-pokeblue)] text-sm min-[375px]:text-base">
                      {fmtPrice(navResult.nav)}
                    </td>
                  </tr>
                  <tr>
                    <td className="pt-1 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                      Retail Price
                    </td>
                    <td colSpan={2} className="pt-1 text-right font-bold text-slate-900 text-sm min-[375px]:text-base">
                      {fmtPrice(navResult.retailPrice)}
                    </td>
                  </tr>
                  <tr>
                    <td className="pt-1 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                      {navResult.premiumDiscount > 0 ? "Premium" : "Discount"}
                    </td>
                    <td
                      colSpan={2}
                      className={`pt-1 text-right font-bold text-sm min-[375px]:text-base ${
                        navResult.premiumDiscount > 0
                          ? "text-[var(--pf-loss-text)]"
                          : "text-[var(--pf-gain-text)]"
                      }`}
                    >
                      {/* A browser may break a line after a minus sign. */}
                      <span className="whitespace-nowrap">
                        {formatMoney(navResult.premiumDiscount, selectedCurrency, {
                          signed: navResult.premiumDiscount > 0,
                        })}
                      </span>{" "}
                      ({Math.abs(navResult.premiumDiscountPercent).toFixed(1)}%)
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* How it works */}
      {packs.length === 0 && (
        <div className="bg-slate-50 rounded-xl p-5 border border-slate-200">
          <h3 className="text-sm font-semibold text-slate-700 mb-3">
            How it works
          </h3>
          <ol className="text-sm text-slate-600 space-y-2 list-decimal list-inside">
            <li>Add the booster packs included in the collection box (pick a set, enter quantity)</li>
            <li>Enter the estimated promo/extras value (coins, promo cards, etc.)</li>
            <li>Enter the retail price of the box</li>
            <li>
              The calculator uses the latest daily booster pack market prices per set,
              then sums everything to compute the NAV
            </li>
            <li>Save and share your recipes to revisit them later</li>
          </ol>
        </div>
      )}

      {confirmStopSharing && (
        <ConfirmDialog
          title="Stop sharing this recipe?"
          confirmLabel="Stop sharing"
          busyLabel="Stopping…"
          tone="danger"
          busy={shareStatus === "working"}
          error={shareStatus === "error" ? SHARING_FAILED_MESSAGE : null}
          fallbackFocusRef={makeShareableRef}
          onConfirm={() => void handleSetSharing(false)}
          onDismiss={() => {
            setConfirmStopSharing(false);
            setShareStatus(keepWorking);
          }}
        >
          <p>Anyone with the current link will no longer be able to open this recipe.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
