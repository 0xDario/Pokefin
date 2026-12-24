"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { useCurrency } from "../../context/CurrencyContext";
import { convertUsd, type Currency } from "../../lib/currency";
import { logCaughtError } from "../../lib/logger";
import { loginPathWithNext } from "../../lib/redirects";
import { RECIPE_NAME_MAX_LEN } from "../../lib/validation";
import CurrencySelector from "../ProductPrices/controls/CurrencySelector";
import ConfirmDialog from "../ui/ConfirmDialog";
import { useFocusAfterBusy } from "../ui/useFocusAfterBusy";
import AmountField from "./AmountField";
import NavResults from "./NavResults";
import PackEditor from "./PackEditor";
import SavedRecipes from "./SavedRecipes";
import type { BoosterPackData } from "./boosterPackData";
import { useBoosterPackPrices } from "./hooks/useBoosterBoxPrices";
import { useBoxRecipes, type RecipeFailure, type SharedRecipeResult } from "./hooks/useBoxRecipes";
import { useEarlyInput } from "./hooks/useEarlyInput";
import { calculateNav } from "./nav";
import { clearDraft, readDraft, writeDraft } from "./recipeDraft";
import {
  EMPTY_FORM,
  asSaved,
  formFromRecipe,
  formProblem,
  isEdited,
  recipeFromForm,
  shownAmount,
  shownText,
  withCurrency,
  type RecipeForm,
} from "./recipeForm";
import type { BoxRecipe } from "./types";

const PAGE = "/box-calculator";

const RECIPE_GONE =
  "This recipe was deleted in another tab or on another device. What you see here is not lost: click Save to keep it as a new recipe.";
const SIGNED_OUT =
  "You are no longer signed in, so this was not done. Sign in again: your recipe stays in this browser.";

/** What became of the shared recipe in the address (?recipe=<code>). */
type SharedRecipe =
  | { status: "loading" | "missing" | "failed" }
  /** It arrived after the visitor had started something else. */
  | { status: "waiting"; recipe: BoxRecipe };

/** Said once, until the visitor goes on. */
type Notice =
  | { kind: "restored" }
  /** Unsaved changes made room for another recipe. */
  | { kind: "replaced"; form: RecipeForm };

const SECONDARY_BUTTON =
  "px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg transition-colors";
const PRIMARY_BUTTON =
  "px-4 py-2 text-sm font-medium bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] disabled:bg-slate-400 text-white rounded-lg transition-colors";

/**
 * Reports ?recipe=. Alone under a <Suspense>, because useSearchParams leaves
 * everything up to the nearest one out of the prerendered page: the calculator
 * itself is in the HTML, and nothing moves when it comes alive.
 */
function SharedCodeSignal({ onCode }: { onCode: (code: string | null) => void }) {
  const code = useSearchParams().get("recipe");
  useEffect(() => onCode(code), [code, onCode]);
  return null;
}

type BoxCalculatorProps = {
  /** Built on the server by box-calculator/page.tsx. Absent: fetched in the browser. */
  initialPackData?: BoosterPackData;
};

export default function BoxCalculator({ initialPackData }: BoxCalculatorProps = {}) {
  const { user, sessionStatus, signedOutHere, loading: checkingSession } = useAuth();
  const userId = sessionStatus === "authenticated" && user ? user.id : null;
  const prices = useBoosterPackPrices(initialPackData);
  const { getPackPrice } = prices;
  const { currency: siteCurrency, preferredCurrency, setCurrency, exchangeRate } = useCurrency();
  const {
    savedRecipes,
    remainingRecipes,
    recipesLoading,
    recipesError,
    reloadRecipes,
    loadMoreRecipes,
    loadingMore,
    loadMoreFailed,
    saveRecipe,
    setRecipeSharing,
    deleteRecipe,
    loadSharedRecipe,
  } = useBoxRecipes();

  const [form, setForm] = useState<RecipeForm>(EMPTY_FORM);
  const edited = isEdited(form);
  const currency = form.amountsCurrency ?? siteCurrency;

  // undefined until the address has been read.
  const [sharedCode, setSharedCode] = useState<string | null | undefined>(undefined);
  const [shared, setShared] = useState<SharedRecipe | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [sharing, setSharing] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [confirmStopSharing, setConfirmStopSharing] = useState(false);
  const [recipeToDelete, setRecipeToDelete] = useState<BoxRecipe | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const savedRecipesRef = useRef<HTMLDivElement>(null);
  // Replaces "Stop sharing" once sharing has stopped, and takes its focus.
  const makeShareableRef = useRef<HTMLButtonElement>(null);

  // The form as it is now, for code that runs after an await.
  const latestForm = useRef(form);
  useEffect(() => {
    latestForm.current = form;
  }, [form]);
  // Bumped whenever the form switches to another recipe. An answer that
  // arrives after that must not touch the new form.
  const formGeneration = useRef(0);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);

  /** The visitor changed the form. */
  const edit = useCallback((change: (form: RecipeForm) => RecipeForm) => {
    setForm(change);
    setNotice(null);
    setProblem(null);
  }, []);

  /** Put another recipe in the form. Nothing that was said about the old one still holds. */
  const replaceForm = useCallback((next: RecipeForm, nextNotice: Notice | null = null) => {
    formGeneration.current += 1;
    clearTimeout(flashTimer.current);
    setForm(next);
    setNotice(nextNotice);
    setProblem(null);
    setShared(null);
    setSaveStatus((status) => (status === "saving" ? status : "idle"));
    setCopyState("idle");
  }, []);

  // ---- The recipe in progress is kept in this browser ----

  // The account the form belongs to; null while nobody was signed in.
  const formOwner = useRef<string | null>(null);
  // Which address the draft was looked up for, and where one was written.
  const draftReadFor = useRef<string | null | undefined>(undefined);
  const draftWrittenFor = useRef<string | null | undefined>(undefined);

  const handleSharedCode = useCallback((code: string | null) => {
    setSharedCode(code);
    setShared(code === null ? null : { status: "loading" });
  }, []);

  const receiveShared = useCallback(
    (answer: SharedRecipeResult, generation: number) => {
      if (generation !== formGeneration.current) return;
      if (answer.status !== "found") setShared(answer);
      // Do not overwrite what the visitor typed meanwhile (review F116).
      else if (isEdited(latestForm.current)) setShared({ status: "waiting", recipe: answer.recipe });
      else replaceForm(formFromRecipe(answer.recipe));
    },
    [replaceForm]
  );

  // Once per address: the visitor's own unsaved version, or else the shared recipe.
  useEffect(() => {
    if (sharedCode === undefined || draftReadFor.current === sharedCode) return;
    const draft = readDraft(sharedCode);
    // Whose it is shows only when we know who is here.
    if (draft && draft.ownerId !== null && sessionStatus === "unknown") return;
    draftReadFor.current = sharedCode;
    if (draft && (draft.ownerId === null || draft.ownerId === userId) && !isEdited(latestForm.current)) {
      formOwner.current = userId;
      replaceForm(draft.form, { kind: "restored" });
    } else if (sharedCode !== null) {
      const generation = (formGeneration.current += 1);
      void loadSharedRecipe(sharedCode).then((answer) => receiveShared(answer, generation));
    }
  }, [sharedCode, sessionStatus, userId, loadSharedRecipe, receiveShared, replaceForm]);

  // The form goes with the visitor who signs in, and stays when a session
  // ends by itself. Nobody else gets to see it.
  useEffect(() => {
    const owner = formOwner.current;
    if (userId !== null) {
      if (owner !== null && owner !== userId) {
        draftWrittenFor.current = undefined;
        replaceForm(EMPTY_FORM);
      }
      formOwner.current = userId;
    } else if (sessionStatus === "anonymous" && signedOutHere && owner !== null) {
      draftWrittenFor.current = undefined;
      replaceForm(EMPTY_FORM);
      formOwner.current = null;
    }
  }, [userId, sessionStatus, signedOutHere, replaceForm]);

  useEffect(() => {
    if (sharedCode === undefined) return;
    if (draftWrittenFor.current !== undefined && (!edited || draftWrittenFor.current !== sharedCode)) {
      clearDraft(draftWrittenFor.current);
      draftWrittenFor.current = undefined;
    }
    if (edited) {
      writeDraft(sharedCode, { form, ownerId: formOwner.current });
      draftWrittenFor.current = sharedCode;
    }
  }, [form, edited, sharedCode, userId]);

  /** The form no longer shows the shared recipe that the address names. */
  const leaveSharedLink = () => {
    if (!sharedCode) return;
    draftReadFor.current = null;
    handleSharedCode(null);
    window.history.replaceState(null, "", PAGE);
  };

  // ---- Currency ----

  // The switch in this page, in the header or in another tab.
  const [seenPreference, setSeenPreference] = useState(preferredCurrency);
  if (preferredCurrency !== seenPreference) {
    setSeenPreference(preferredCurrency);
    setForm(withCurrency(form, preferredCurrency, exchangeRate));
  }

  const handleCurrencyChange = (next: Currency) => {
    setCurrency(next);
    setForm((current) => withCurrency(current, next, exchangeRate));
  };

  // ---- Open, new, save, share, delete ----

  const switchTo = (next: RecipeForm) => {
    const current = latestForm.current;
    const unsaved = isEdited(current) && current.packs.length > 0;
    replaceForm(next, unsaved ? { kind: "replaced", form: current } : null);
    leaveSharedLink();
  };

  /** Say why it did not work, and let the form go on from there. */
  const reportFailure = (failure: RecipeFailure, recipeId: number | undefined) => {
    if (failure.reason === "gone" && latestForm.current.id === recipeId) {
      setForm((current) => ({ ...current, id: undefined, shareCode: null, baseline: "" }));
    }
    // AuthContext says it, and this page starts afresh for the other account.
    if (failure.reason === "accountChanged") return;
    setProblem(
      failure.reason === "gone"
        ? RECIPE_GONE
        : failure.reason === "signedOut"
          ? SIGNED_OUT
          : failure.message
    );
  };

  // One save or sharing change at a time: overlapping answers for the same
  // recipe could replace a new share code with an old one.
  const busy = saveStatus === "saving" || sharing;
  useFocusAfterBusy(busy);

  const handleSave = async () => {
    const recipe = recipeFromForm(form, currency, exchangeRate);
    const refusal = formProblem(form, recipe);
    setNotice(null);
    setProblem(refusal);
    if (refusal) return;

    const saveKey = form.saveKey ?? crypto.randomUUID();
    const sent = asSaved(form);
    setForm((current) => ({ ...current, saveKey }));
    clearTimeout(flashTimer.current);
    setCopyState("idle");
    setSaveStatus("saving");

    const generation = formGeneration.current;
    const result = await saveRecipe(recipe, saveKey);
    if (generation !== formGeneration.current) {
      setSaveStatus("idle");
      return;
    }
    if (!result.ok) {
      setSaveStatus("idle");
      reportFailure(result, recipe.id);
      return;
    }
    // Only what was sent is saved: the visitor can have typed on meanwhile.
    setForm((current) => ({
      ...current,
      id: result.recipe.id,
      shareCode: result.recipe.shareCode ?? null,
      baseline: sent.baseline,
    }));
    setSaveStatus("saved");
    flashTimer.current = setTimeout(() => setSaveStatus("idle"), 2000);
    leaveSharedLink();
  };

  const shareUrl = form.shareCode
    ? `${typeof window === "undefined" ? "" : window.location.origin}${PAGE}?recipe=${form.shareCode}`
    : null;

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    const generation = formGeneration.current;
    let copied = true;
    try {
      // navigator.clipboard is undefined outside secure contexts; that
      // TypeError lands in the catch too.
      await navigator.clipboard.writeText(shareUrl);
    } catch (error) {
      // Report failure and show the link for manual copying (review F116).
      logCaughtError("share_link_copy_failed", error);
      copied = false;
    }
    if (generation !== formGeneration.current) return;
    // One timer for both buttons: this ends a "Saved!" that is still shown.
    clearTimeout(flashTimer.current);
    setSaveStatus((status) => (status === "saved" ? "idle" : status));
    setCopyState(copied ? "copied" : "failed");
    if (copied) flashTimer.current = setTimeout(() => setCopyState("idle"), 2000);
  };

  const handleSetSharing = async (makePublic: boolean) => {
    const recipeId = form.id;
    if (recipeId === undefined) return;
    setSharing(true);
    setProblem(null);
    setDialogError(null);
    const generation = formGeneration.current;
    const result = await setRecipeSharing(recipeId, makePublic);
    setSharing(false);
    if (generation !== formGeneration.current) {
      setConfirmStopSharing(false);
      return;
    }
    if (result.ok) {
      setConfirmStopSharing(false);
      setCopyState("idle");
      setForm((current) => ({ ...current, shareCode: result.recipe.shareCode ?? null }));
    } else if (!makePublic && result.reason === "failed") {
      setDialogError(result.message);
    } else {
      setConfirmStopSharing(false);
      reportFailure(result, recipeId);
    }
  };

  const handleDelete = async (recipe: BoxRecipe) => {
    const recipeId = recipe.id as number;
    setDeleting(true);
    setDialogError(null);
    const result = await deleteRecipe(recipeId);
    setDeleting(false);
    if (!result.ok && result.reason === "failed") {
      setDialogError(result.message);
      return;
    }
    setRecipeToDelete(null);
    if (!result.ok) reportFailure(result, undefined);
    else if (latestForm.current.id === recipeId) replaceForm(EMPTY_FORM);
  };

  const closeDialog = () => {
    setConfirmStopSharing(false);
    setRecipeToDelete(null);
    setDialogError(null);
  };

  // ---- What the page shows ----

  const setNames = useMemo(
    () => new Map([...prices.untracked, ...prices.sets].map((set) => [set.id, set.name])),
    [prices.sets, prices.untracked]
  );
  const packs = useMemo(
    () =>
      form.packs.map((pack) => ({
        ...pack,
        setName: setNames.get(pack.setId) ?? `Set #${pack.setId}`,
      })),
    [form.packs, setNames]
  );
  const convertPrice = useCallback(
    (usd: number) => convertUsd(usd, currency, exchangeRate),
    [currency, exchangeRate]
  );
  const retailPrice = shownAmount(form.retail, currency, exchangeRate);
  const promoValue = shownAmount(form.promo, currency, exchangeRate);
  const navResult = useMemo(
    () => calculateNav(packs, promoValue, retailPrice, getPackPrice, convertPrice),
    [packs, promoValue, retailPrice, getPackPrice, convertPrice]
  );
  // calculateNav refuses to value a recipe containing an unpriced pack. Say so,
  // otherwise the results panel just silently fails to appear.
  const pricesReady = !prices.loading && !prices.error;
  const unpricedPacks = pricesReady
    ? packs.filter((pack) => getPackPrice(pack.setId) === null)
    : [];

  const loginPath = loginPathWithNext(sharedCode ? `${PAGE}?recipe=${sharedCode}` : PAGE);
  const hasUnsavedChanges = userId !== null && form.id !== undefined && edited;

  useEarlyInput(nameRef, (name) => edit((current) => ({ ...current, name })));

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <Suspense fallback={null}>
        <SharedCodeSignal onCode={handleSharedCode} />
      </Suspense>

      {/* Currency Selector */}
      <div>
        <CurrencySelector value={currency} onChange={handleCurrencyChange} />
        {currency === "CAD" && exchangeRate === null && (
          <p role="status" className="mt-2 text-xs font-medium text-amber-800">
            We could not get the exchange rate. The amounts below are in CAD, so pack prices and
            the result will show when the rate is back.
          </p>
        )}
      </div>

      {/* Recipe Name + Actions */}
      <div className="bg-white rounded-xl shadow-sm p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <input
            ref={nameRef}
            type="text"
            autoComplete="off"
            maxLength={RECIPE_NAME_MAX_LEN}
            value={form.name}
            onChange={(e) => edit((current) => ({ ...current, name: e.target.value }))}
            className="min-w-0 flex-1 text-lg font-semibold bg-transparent border-b-2 border-transparent hover:border-slate-300 focus:border-[var(--pf-pokeblue)] outline-none py-1 text-slate-900 transition-colors"
            aria-label="Recipe name"
            placeholder="Recipe name…"
          />
          <div className="flex flex-wrap items-center gap-2">
            {sessionStatus === "anonymous" ? (
              <Link href={loginPath} className={PRIMARY_BUTTON}>
                Sign in to save
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={busy || userId === null}
                className={PRIMARY_BUTTON}
              >
                {saveStatus === "saving"
                  ? "Saving…"
                  : saveStatus === "saved" && !edited
                    ? "Saved!"
                    : form.id !== undefined
                      ? "Update"
                      : "Save"}
              </button>
            )}
            {userId !== null && form.id !== undefined && !form.shareCode && (
              <button
                type="button"
                ref={makeShareableRef}
                onClick={() => void handleSetSharing(true)}
                disabled={busy}
                title="Anyone with the link can view the last saved version of this recipe"
                className={SECONDARY_BUTTON}
              >
                {sharing ? "Sharing…" : "Make shareable"}
              </button>
            )}
            {userId !== null && form.shareCode && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopyShareLink()}
                  className={SECONDARY_BUTTON}
                >
                  {copyState === "copied" ? "Copied!" : "Copy share link"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProblem(null);
                    setDialogError(null);
                    setConfirmStopSharing(true);
                  }}
                  disabled={busy}
                  className={SECONDARY_BUTTON}
                >
                  Stop sharing
                </button>
              </>
            )}
            <button type="button" onClick={() => switchTo(EMPTY_FORM)} className={SECONDARY_BUTTON}>
              New
            </button>
          </div>
        </div>

        {hasUnsavedChanges && (
          <p role="status" className="text-sm font-medium text-amber-800">
            Unsaved changes.{" "}
            {form.shareCode && "Your share link shows the last saved version until you click Update."}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-sm text-rose-600">
            {problem}
          </p>
        )}
        {notice?.kind === "restored" && (
          <p role="status" className="text-sm text-slate-600">
            We kept the recipe you were working on.{" "}
            {userId !== null && `Click ${form.id === undefined ? "Save" : "Update"} to keep it in your account.`}
          </p>
        )}
        {notice?.kind === "replaced" && (
          <p role="status" className="text-sm text-slate-600 break-words">
            Your changes to &ldquo;{notice.form.name.trim() || "the recipe"}&rdquo; were not saved.{" "}
            <button
              type="button"
              onClick={() => replaceForm(notice.form)}
              className="font-medium text-[var(--pf-pokeblue)] underline"
            >
              Bring them back
            </button>
          </p>
        )}
        {copyState === "failed" && shareUrl && (
          <div>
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
        <SharedRecipeStatus
          shared={shared}
          onRetry={() => {
            if (!sharedCode) return;
            const generation = formGeneration.current;
            setShared({ status: "loading" });
            void loadSharedRecipe(sharedCode).then((answer) => receiveShared(answer, generation));
          }}
          onOpen={(recipe) => {
            const current = latestForm.current;
            replaceForm(formFromRecipe(recipe), { kind: "replaced", form: current });
          }}
        />

        {userId !== null ? (
          <SavedRecipes
            recipes={savedRecipes}
            remaining={remainingRecipes}
            loading={recipesLoading}
            failed={recipesError}
            onRetry={reloadRecipes}
            openId={form.id}
            onOpen={(recipe) => switchTo(formFromRecipe(recipe))}
            onDelete={(recipe) => {
              setDialogError(null);
              setRecipeToDelete(recipe);
            }}
            onLoadMore={() => void loadMoreRecipes()}
            loadingMore={loadingMore}
            loadMoreFailed={loadMoreFailed}
            focusRef={savedRecipesRef}
          />
        ) : (
          <p className="min-h-10 text-sm text-slate-600 sm:min-h-5">
            {sessionStatus === "anonymous" || checkingSession ? (
              // While we ask, the text only holds its place: nothing moves
              // when the answer is that nobody is signed in.
              <span className={sessionStatus === "anonymous" ? undefined : "invisible"}>
                Saving and sharing need a free account.{" "}
                <Link href="/auth/signup" className="font-medium text-[var(--pf-pokeblue)] underline">
                  Sign up
                </Link>{" "}
                or sign in: your recipe stays in this browser.
              </span>
            ) : (
              "We could not check whether you are signed in, so saving is off for now. We keep trying."
            )}
          </p>
        )}
      </div>

      <PackEditor
        packs={packs}
        prices={prices}
        convertPrice={convertPrice}
        currency={currency}
        onChange={(change) => edit((current) => ({ ...current, packs: change(current.packs) }))}
      />

      {/* Promo Value + Retail Price */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <AmountField
          label="Promo / Extras Value"
          hint="Estimated value of promos, coins, stickers, etc."
          currency={currency}
          text={shownText(form.promo, currency, exchangeRate)}
          onChange={(text) =>
            edit((current) => ({ ...current, promo: { text, currency }, amountsCurrency: currency }))
          }
        />
        <AmountField
          label="Retail / Sticker Price"
          hint="The price you'd pay for this collection box."
          currency={currency}
          text={shownText(form.retail, currency, exchangeRate)}
          onChange={(text) =>
            edit((current) => ({ ...current, retail: { text, currency }, amountsCurrency: currency }))
          }
        />
      </div>

      {unpricedPacks.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          <span className="font-medium text-slate-900">NAV unavailable:</span> there is no current
          price for {unpricedPacks.map((pack) => pack.setName).join(", ")}. Valuing{" "}
          {unpricedPacks.length === 1 ? "it" : "them"} at zero would understate the box. Remove{" "}
          {unpricedPacks.length === 1 ? "it" : "them"} and add what{" "}
          {unpricedPacks.length === 1 ? "it is" : "they are"} worth to Promo / Extras instead.
        </div>
      )}
      {packs.length > 0 && retailPrice === 0 && unpricedPacks.length === 0 && (
        <p className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          Enter the retail price to see whether this box is a good deal.
        </p>
      )}

      {navResult && <NavResults navResult={navResult} currency={currency} />}

      {/* How it works */}
      {packs.length === 0 && (
        <div className="bg-slate-50 rounded-xl p-5 border border-slate-200">
          <h2 className="text-sm font-semibold text-slate-700 mb-3">How it works</h2>
          <ol className="text-sm text-slate-600 space-y-2 list-decimal list-inside">
            <li>Add the booster packs included in the collection box (pick a set, enter quantity)</li>
            <li>Enter the estimated promo/extras value (coins, promo cards, etc.)</li>
            <li>Enter the retail price of the box</li>
            <li>
              The calculator uses the latest daily booster pack market prices per set,
              then sums everything to compute the NAV
            </li>
            <li>With a free account, save and share your recipes to revisit them later</li>
          </ol>
        </div>
      )}

      {userId !== null && confirmStopSharing && (
        <ConfirmDialog
          title="Stop sharing this recipe?"
          confirmLabel="Stop sharing"
          busyLabel="Stopping…"
          tone="danger"
          busy={sharing}
          error={dialogError}
          fallbackFocusRef={makeShareableRef}
          onConfirm={() => void handleSetSharing(false)}
          onDismiss={closeDialog}
        >
          <p>Anyone with the current link will no longer be able to open this recipe.</p>
        </ConfirmDialog>
      )}
      {userId !== null && recipeToDelete && (
        <ConfirmDialog
          title="Delete this recipe?"
          confirmLabel="Delete recipe"
          busyLabel="Deleting…"
          tone="danger"
          busy={deleting}
          error={dialogError}
          fallbackFocusRef={savedRecipesRef}
          onConfirm={() => void handleDelete(recipeToDelete)}
          onDismiss={closeDialog}
        >
          <p className="break-words">
            &ldquo;{recipeToDelete.name}&rdquo; will be deleted for good.
            {recipeToDelete.shareCode && " Its share link will stop working."}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function SharedRecipeStatus({
  shared,
  onRetry,
  onOpen,
}: {
  shared: SharedRecipe | null;
  onRetry: () => void;
  onOpen: (recipe: BoxRecipe) => void;
}) {
  if (!shared) return null;
  if (shared.status === "failed") {
    return (
      <p role="alert" className="text-sm text-rose-600">
        We could not load the shared recipe.{" "}
        <button type="button" onClick={onRetry} className="underline">
          Try again
        </button>
      </p>
    );
  }
  return (
    <p role="status" className="text-sm text-slate-600 break-words">
      {shared.status === "loading" && "Loading the shared recipe…"}
      {shared.status === "missing" && "This shared recipe link is invalid or is no longer shared."}
      {shared.status === "waiting" && (
        <>
          The shared recipe &ldquo;{shared.recipe.name}&rdquo; is ready. We kept what you had
          started.{" "}
          <button
            type="button"
            onClick={() => onOpen(shared.recipe)}
            className="font-medium text-[var(--pf-pokeblue)] underline"
          >
            Open the shared recipe
          </button>
        </>
      )}
    </p>
  );
}
