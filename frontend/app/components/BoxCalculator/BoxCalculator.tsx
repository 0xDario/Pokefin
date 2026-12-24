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
import {
  clearDraft,
  draftsFor,
  draftsInOtherTabs,
  holdDraft,
  onSaveSettled,
  readDraft,
  settleSave,
  writeDraft,
  type RecipeDraft,
} from "./recipeDraft";
import {
  EMPTY_FORM,
  asSaved,
  formFromRecipe,
  formProblem,
  isEdited,
  isUnconfirmed,
  isUnsaved,
  recipeFromForm,
  shownAmount,
  shownText,
  typedMoney,
  withCurrency,
  withSaved,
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

interface Notice {
  /** Said until the visitor goes on. */
  restored?: boolean;
  /** Unsaved changes that made room for another recipe. Offered until the visitor goes on. */
  replaced?: RecipeDraft;
  /** Other unsaved recipes in this browser. Offered as long as this one is open. */
  kept?: RecipeDraft[];
  /** The name of a kept recipe that cannot be opened here. */
  elsewhere?: string;
}

const NEW_DRAFT: RecipeDraft = { id: "", form: EMPTY_FORM, ownerId: null, sharedCode: null };
/** Another recipe for the form. The visitor who is here becomes its owner. */
const newDraft = (form: RecipeForm, sharedCode: string | null = null): RecipeDraft => ({
  id: crypto.randomUUID(),
  form,
  ownerId: null,
  sharedCode,
});
const nameOf = (form: RecipeForm) => form.name.trim() || "Recipe without a name";
/** Something the visitor would miss, and not only a price or a name. */
const isWork = (form: RecipeForm) => isEdited(form) && form.packs.length > 0;

const SECONDARY_BUTTON =
  "px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg transition-colors";
const LINK_BUTTON = "font-medium text-[var(--pf-pokeblue)] underline";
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

  const [draft, setDraft] = useState(NEW_DRAFT);
  const { form } = draft;
  const edited = isEdited(form);
  const setForm = useCallback(
    (change: (form: RecipeForm) => RecipeForm) =>
      setDraft((current) => ({ ...current, form: change(current.form) })),
    []
  );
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

  // The recipe as it is now, for code that runs after an await.
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  // Bumped whenever the form switches to another recipe. An answer that
  // arrives after that must not touch the new form.
  const formGeneration = useRef(0);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasLeft = useRef(false);
  useEffect(() => {
    hasLeft.current = false;
    return () => {
      hasLeft.current = true;
      clearTimeout(flashTimer.current);
    };
  }, []);

  /** What was said about the last step no longer holds; the kept recipes are still there. */
  const goOn = useCallback(() => {
    setNotice((current) => (current?.kept?.length ? { kept: current.kept } : null));
    setProblem(null);
  }, []);

  /** The visitor changed the form. */
  const edit = useCallback(
    (change: (form: RecipeForm) => RecipeForm) => {
      const newId = crypto.randomUUID();
      setDraft((current) => ({
        ...current,
        id: current.id || newId,
        form: change(current.form),
      }));
      goOn();
    },
    [goOn]
  );

  /** Put another recipe in the form. Nothing that was said about the old one still holds. */
  const show = useCallback((next: RecipeDraft, nextNotice: Notice | null = null) => {
    formGeneration.current += 1;
    clearTimeout(flashTimer.current);
    setDraft(next);
    setNotice(nextNotice);
    setProblem(null);
    setShared(null);
    setSaveStatus((status) => (status === "saving" ? status : "idle"));
    setCopyState("idle");
  }, []);

  // ---- The recipe in progress is kept in this browser ----

  // The code in the address; undefined until it has been read.
  const address = useRef<string | null | undefined>(undefined);
  // Set when the page has to find out what to show: at the start, after going
  // to another address, and for another account.
  const [lookup, setLookup] = useState<{ code: string | null } | null>(null);
  const lookedUp = useRef<typeof lookup>(null);

  // The address changed by itself: the first look, a link, Back or Forward.
  const handleSharedCode = useCallback(
    (code: string | null) => {
      if (code === address.current) return;
      const isFirst = address.current === undefined;
      address.current = code;
      setSharedCode(code);
      // At first, what was typed before the page came alive stays. Later, the
      // recipe that was here stays kept for its own address.
      if (isFirst) setDraft((current) => ({ ...current, sharedCode: code }));
      else show(newDraft(EMPTY_FORM, code));
      setShared(code === null ? null : { status: "loading" });
      setLookup({ code });
    },
    [show]
  );

  const receiveShared = useCallback(
    (answer: SharedRecipeResult, generation: number) => {
      if (generation !== formGeneration.current) return;
      if (answer.status !== "found") setShared(answer);
      // Do not overwrite what the visitor typed meanwhile (review F116).
      else if (isEdited(latest.current.form)) {
        setShared({ status: "waiting", recipe: answer.recipe });
      } else show(newDraft(formFromRecipe(answer.recipe), address.current));
    },
    [show]
  );

  // Once per lookup: what the visitor left unsaved, or else the shared recipe.
  useEffect(() => {
    if (!lookup || lookedUp.current === lookup) return;
    const { code } = lookup;
    const kept = draftsFor(code);
    // Whose they are shows only when we know who is here.
    if (sessionStatus === "unknown" && kept.some((other) => other.ownerId !== null)) return;
    lookedUp.current = lookup;
    const generation = formGeneration.current;
    const loadShared = () => {
      if (code === null) return;
      void loadSharedRecipe(code).then((answer) => receiveShared(answer, generation));
    };
    const own = kept.filter(({ ownerId }) => ownerId === null || ownerId === userId);
    if (own.length === 0) return loadShared();
    draftsInOtherTabs((elsewhere) => {
      if (hasLeft.current || generation !== formGeneration.current) return;
      const free = own.filter(({ id }) => !elsewhere.has(id) && id !== latest.current.id);
      if (free.length === 0) {
        const other = own.find(({ id }) => elsewhere.has(id));
        if (code === null && other) setNotice({ elsewhere: nameOf(other.form) });
        loadShared();
      } else if (isEdited(latest.current.form)) {
        // The visitor was faster. Both recipes stay.
        setShared(null);
        setNotice({ kept: free });
      } else {
        show({ ...free[0], sharedCode: code }, { restored: true, kept: free.slice(1) });
      }
    });
  }, [lookup, sessionStatus, userId, loadSharedRecipe, receiveShared, show]);

  // The form goes with the visitor who signs in, and stays when a session
  // ends by itself. Nobody else gets to see it: it waits for its owner.
  const { ownerId } = draft;
  useEffect(() => {
    const isOthers =
      ownerId !== null &&
      (userId !== null ? ownerId !== userId : sessionStatus === "anonymous" && signedOutHere);
    if (isOthers) {
      const code = address.current ?? null;
      show(newDraft(EMPTY_FORM, code));
      setShared(code === null ? null : { status: "loading" });
      setLookup({ code });
    } else if (ownerId === null && userId !== null) {
      setDraft((current) => ({ ...current, ownerId: userId }));
    }
  }, [ownerId, userId, sessionStatus, signedOutHere, show]);

  // Depends on nothing but the recipe itself, so that nobody else's name and
  // no other address can get onto it.
  useEffect(() => {
    if (sharedCode === undefined || draft.id === "") return;
    if (isUnsaved(draft.form)) writeDraft(draft);
    else clearDraft(draft.id);
  }, [draft, sharedCode]);

  const draftId = draft.id;
  useEffect(() => {
    let release = holdDraft(draftId);
    // A page that waits behind the Back button does not show anything.
    const onHide = () => release();
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) release = holdDraft(draftId);
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      release();
    };
  }, [draftId]);

  // Also for a save that was sent before the visitor left this page and came back.
  const savingDraft = useRef<string | null>(null);
  useEffect(
    () =>
      onSaveSettled(({ draftId: savedId, saved }) => {
        setDraft((current) =>
          current.id === savedId ? { ...current, form: withSaved(current.form, saved) } : current
        );
        setNotice((current) => {
          if (!current) return null;
          const { restored, replaced, kept, elsewhere } = current;
          const changes = replaced?.id === savedId ? withSaved(replaced.form, saved) : null;
          return {
            restored: restored && latest.current.id !== savedId,
            replaced:
              replaced && changes
                ? isEdited(changes)
                  ? { ...replaced, form: changes }
                  : undefined
                : replaced,
            kept: kept?.filter(({ id }) => id !== savedId),
            elsewhere,
          };
        });
        if (savingDraft.current !== savedId) reloadRecipes();
      }),
    [reloadRecipes]
  );

  /** The form no longer shows the shared recipe that the address names. */
  const leaveSharedLink = () => {
    if (!address.current) return;
    address.current = null;
    setSharedCode(null);
    setShared(null);
    setDraft((current) => ({ ...current, sharedCode: null }));
    window.history.replaceState(null, "", PAGE);
    // The link hid the visitor's own unsaved recipes.
    const generation = formGeneration.current;
    draftsInOtherTabs((elsewhere) => {
      if (hasLeft.current || generation !== formGeneration.current) return;
      const kept = draftsFor(null).filter(
        ({ id, ownerId: owner }) =>
          id !== latest.current.id && !elsewhere.has(id) && (owner === null || owner === userId)
      );
      setNotice((current) => ({ ...current, kept }));
    });
  };

  /** Open a recipe that waits in this browser. What is in the form then waits too. */
  const openKept = (wanted: RecipeDraft) => {
    draftsInOtherTabs((elsewhere) => {
      const rest = notice?.kept?.filter(({ id }) => id !== wanted.id) ?? [];
      const stored = elsewhere.has(wanted.id) ? null : readDraft(wanted.id);
      if (!stored) {
        setNotice({ kept: rest, elsewhere: nameOf(wanted.form) });
        return;
      }
      const current = latest.current;
      const waits = isWork(current.form);
      if (!waits) clearDraft(current.id);
      show(
        { ...stored, sharedCode: address.current ?? null },
        waits
          ? { kept: [current, ...rest] }
          : { kept: rest, replaced: isEdited(current.form) ? current : undefined }
      );
    });
  };

  // ---- Currency ----

  // The switch in this page, in the header or in another tab.
  const [seenPreference, setSeenPreference] = useState(preferredCurrency);
  if (preferredCurrency !== seenPreference) {
    setSeenPreference(preferredCurrency);
    setForm((current) => withCurrency(current, preferredCurrency, exchangeRate));
  }

  const handleCurrencyChange = (next: Currency) => {
    setCurrency(next);
    setForm((current) => withCurrency(current, next, exchangeRate));
  };

  // ---- Open, new, save, share, delete ----

  const switchTo = (next: RecipeForm) => {
    const current = latest.current;
    clearDraft(current.id);
    show(newDraft(next), {
      replaced: isWork(current.form) ? current : undefined,
      kept: notice?.kept,
    });
    leaveSharedLink();
  };

  /** Say why it did not work, and let the form go on from there. */
  const reportFailure = (failure: RecipeFailure, recipeId: number | undefined) => {
    if (failure.reason === "gone" && latest.current.form.id === recipeId) {
      setForm((current) => ({
        ...current,
        id: undefined,
        shareCode: null,
        saveKey: undefined,
        baseline: "",
      }));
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
    goOn();
    setProblem(refusal);
    if (refusal || !recipe) return;

    const saveKey = form.saveKey ?? crypto.randomUUID();
    const { baseline } = asSaved(form);
    setForm((current) => ({ ...current, saveKey }));
    clearTimeout(flashTimer.current);
    setCopyState("idle");
    setSaveStatus("saving");

    savingDraft.current = draftId;
    const result = await saveRecipe(recipe, saveKey);
    if (result.ok) {
      const { id, shareCode = null } = result.recipe;
      settleSave({ draftId, saved: { id: id as number, shareCode, baseline } });
    }
    if (hasLeft.current) return;
    if (latest.current.id !== draftId) {
      setSaveStatus("idle");
      return;
    }
    if (!result.ok) {
      setSaveStatus("idle");
      reportFailure(result, recipe.id);
      return;
    }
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
    else if (latest.current.form.id === recipeId) {
      clearDraft(latest.current.id);
      show(newDraft(EMPTY_FORM), { kept: notice?.kept });
    }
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
    () =>
      promoValue === null || retailPrice === null
        ? null
        : calculateNav(packs, promoValue, retailPrice, getPackPrice, convertPrice),
    [packs, promoValue, retailPrice, getPackPrice, convertPrice]
  );
  // calculateNav refuses to value a recipe containing an unpriced pack. Say so,
  // otherwise the results panel just silently fails to appear.
  const pricesReady = !prices.loading && !prices.error;
  const unpricedPacks = pricesReady
    ? packs.filter((pack) => getPackPrice(pack.setId) === null)
    : [];

  const unconverted = [
    ...(retailPrice === null ? [`the retail price of ${typedMoney(form.retail)}`] : []),
    ...(promoValue === null ? [`the promo value of ${typedMoney(form.promo)}`] : []),
  ].join(" and ");

  /** "Your recipe stays in this browser", also a shared one that was not changed. */
  const keepForSignUp = () => {
    if (form.packs.length > 0 && form.id === undefined && !isUnsaved(form)) {
      writeDraft({ ...draft, form: { ...form, baseline: "" } });
    }
  };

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
        {notice?.restored && (
          <p role="status" className="text-sm text-slate-600">
            We kept the recipe you were working on.{" "}
            {userId !== null &&
              (isUnconfirmed(form)
                ? "Your last save was not confirmed. Click Save to make sure it is in your account."
                : `Click ${form.id === undefined ? "Save" : "Update"} to keep it in your account.`)}
          </p>
        )}
        {notice?.replaced && (
          <p role="status" className="text-sm text-slate-600 break-words">
            Your changes to &ldquo;{nameOf(notice.replaced.form)}&rdquo; were not saved.{" "}
            <button
              type="button"
              onClick={() => {
                const { replaced, kept } = notice;
                if (replaced) show({ ...replaced, sharedCode: address.current ?? null }, { kept });
              }}
              className={LINK_BUTTON}
            >
              Bring them back
            </button>
          </p>
        )}
        {notice?.elsewhere && (
          <p role="status" className="text-sm text-slate-600 break-words">
            Your recipe &ldquo;{notice.elsewhere}&rdquo; is open in another tab, or was saved or
            removed there.
          </p>
        )}
        {notice?.kept && notice.kept.length > 0 && (
          <div role="status" className="text-sm text-slate-600 break-words">
            {notice.kept.length === 1
              ? "You also have an unsaved recipe in this browser:"
              : "You also have unsaved recipes in this browser:"}
            <ul className="mt-1 space-y-1">
              {notice.kept.map((other) => (
                <li key={other.id}>
                  <button
                    type="button"
                    onClick={() => openKept(other)}
                    className={`max-w-full text-left ${LINK_BUTTON}`}
                  >
                    {nameOf(other.form)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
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
            const current = latest.current;
            // From now on the link stands for the shared recipe again.
            if (isWork(current.form)) writeDraft({ ...current, sharedCode: null });
            else clearDraft(current.id);
            show(newDraft(formFromRecipe(recipe), sharedCode), {
              replaced: current,
              kept: notice?.kept,
            });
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
                <Link href="/auth/signup" onClick={keepForSignUp} className={LINK_BUTTON}>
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
      {unconverted && (
        <p className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          We could not get the exchange rate, so we cannot convert {unconverted}. Enter it in{" "}
          {currency}, or try again later.
        </p>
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
            className={LINK_BUTTON}
          >
            Open the shared recipe
          </button>
        </>
      )}
    </p>
  );
}
