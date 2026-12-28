"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { useCurrency } from "../../context/CurrencyContext";
import { convertUsd, type Currency } from "../../lib/currency";
import { formatInteger } from "../../lib/format";
import { writeAfterRenewal } from "../../lib/locationSearch";
import { logCaughtError } from "../../lib/logger";
import { loginPathWithNext, signupPathWithNext } from "../../lib/redirects";
import { RECIPE_NAME_MAX_LEN } from "../../lib/validation";
import { EarlyClickRecorder, replayEarlyClicks } from "../EarlyClicks";
import CurrencySelector from "../ProductPrices/controls/CurrencySelector";
import ConfirmDialog from "../ui/ConfirmDialog";
import { useFocusAfterBusy } from "../ui/useFocusAfterBusy";
import AmountField from "./AmountField";
import NavResults, { verdictText } from "./NavResults";
import PackEditor from "./PackEditor";
import SavedRecipes from "./SavedRecipes";
import type { BoosterPackData } from "./boosterPackData";
import { useBoosterPackPrices } from "./hooks/useBoosterBoxPrices";
import {
  useBoxRecipes,
  type RecipeChanged,
  type RecipeFailure,
  type RecipeResult,
  type SharedRecipeResult,
} from "./hooks/useBoxRecipes";
import { useEarlyInput } from "./hooks/useEarlyInput";
import { calculateNav } from "./nav";
import {
  canKeepDrafts,
  clearDraft,
  draftsFor,
  draftsInOtherTabs,
  holdDraft,
  isCopy,
  onSaveSettled,
  readDraft,
  settleSave,
  writeDraft,
  type RecipeDraft,
} from "./recipeDraft";
import {
  EMPTY_FORM,
  asNew,
  asSent,
  changedParts,
  contentOf,
  formFromRecipe,
  formProblem,
  isEdited,
  isNewer,
  isRefused,
  isUnconfirmed,
  isUnsaved,
  rebase,
  recipeFromForm,
  shownAmount,
  shownText,
  typedMoney,
  withCurrency,
  withSaved,
  type RecipeForm,
  type RecipePart,
} from "./recipeForm";
import type { BoxRecipe } from "./types";

const PAGE = "/box-calculator";

const RECIPE_GONE =
  "This recipe was deleted in another tab or on another device. What you see here is not lost: click Save to keep it as a new recipe.";
const SIGNED_OUT =
  "You are no longer signed in, so this was not done. Sign in again: your recipe stays in this browser for 30 days.";
const NOT_SAVED = "We couldn't save this recipe. Please try again.";

/** What the newer version has that the visitor has otherwise. */
const OTHER_PART: Readonly<Record<RecipePart, string>> = {
  name: "a different name",
  packs: "different packs",
  amounts: "different prices",
};
const otherParts = (parts: RecipePart[]): string =>
  parts.map((part) => OTHER_PART[part]).join(", ").replace(/, ([^,]*)$/, " and $1");

/** The verdict and the packs change with every key press. They are read out once it stops. */
const SAY_PAUSE_MS = 1000;

/** What became of the shared recipe in the address (?recipe=<code>). */
type SharedRecipe =
  | { status: "loading" | "missing" | "failed" }
  /** It arrived after the visitor had started something else. */
  | { status: "waiting"; recipe: BoxRecipe };

/** `problem`: why the last try to save it failed, after the visitor had gone on. */
type KeptRecipe = RecipeDraft & { problem?: string };

interface Notice {
  /** Said until the visitor goes on. */
  restored?: boolean;
  /** What just made room for another recipe. When the visitor goes on, it joins the kept ones. */
  replaced?: RecipeDraft;
  /** Other unsaved recipes in this browser. Offered as long as this one is open. */
  kept?: KeptRecipe[];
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
const isWork = (form: RecipeForm) =>
  isUnconfirmed(form) || (isEdited(form) && form.packs.length > 0);

/** The link of the shared recipe that the form started from. null for one of its own, or a saved one. */
const startedFrom = ({ form, sharedCode }: RecipeDraft): string | null =>
  form.id === undefined && form.baseline !== EMPTY_FORM.baseline ? sharedCode : null;

/** `draft` for the address `code`. One that waited elsewhere did not start from the link here. */
const movedTo = (code: string | null, draft: RecipeDraft): RecipeDraft => {
  if (code === null || code === draft.sharedCode) return draft;
  const { form } = draft;
  const moved = form.id === undefined ? { ...form, baseline: EMPTY_FORM.baseline } : form;
  return { ...draft, form: moved, sharedCode: code };
};

/** The recipes that stay offered when the visitor goes on. */
const keptIn = (notice: Notice | null): KeptRecipe[] => {
  const { replaced, kept = [] } = notice ?? {};
  return replaced && isWork(replaced.form) ? [replaced, ...kept] : kept;
};
const without = (notice: Notice | null, id: string): Notice => ({
  ...notice,
  replaced: notice?.replaced?.id === id ? undefined : notice?.replaced,
  kept: notice?.kept?.filter((other) => other.id !== id),
});
/** `notice`, also offering those of `found` that it does not offer yet. */
const withKept = (notice: Notice | null, found: RecipeDraft[]): Notice => {
  const { replaced, kept = [] } = notice ?? {};
  const known = new Set([replaced?.id, ...kept.map(({ id }) => id)]);
  return { ...notice, kept: [...kept, ...found.filter(({ id }) => !known.has(id))] };
};

const SECONDARY_BUTTON =
  "px-4 py-2 text-sm font-medium bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg transition-colors";
const LINK_BUTTON = "font-medium text-[var(--pf-pokeblue)] underline";
const PRIMARY_BUTTON =
  "px-4 py-2 text-sm font-medium bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] disabled:bg-slate-400 text-white rounded-lg transition-colors";
/**
 * The buttons for sharing come and go after a save, and must never take the
 * place of Save or New: a click meant for those would make the recipe public.
 * On a phone the row starts at the left edge, so they go behind the two. From
 * `sm` on it ends at the right edge, so they go in front of them.
 */
const BESIDE_SAVE = "order-last sm:order-first";
/**
 * Nor may "Make shareable" wrap onto a line of its own: "Show saved recipes"
 * was there. Narrower buttons fit beside each other from 320 px on, also while
 * the first one says "Saving…". Below that, and with large text, the text of
 * "Make shareable" wraps, also inside a word, while Save and New stay in place.
 */
const SAVE_ROW = "flex items-start gap-2 max-[389px]:*:px-2";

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
  const { user, sessionStatus, sessionNotice, loading: checkingSession } = useAuth();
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
  const [toDiscard, setToDiscard] = useState<RecipeDraft | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  /** What a save found in the account instead of the version that the form had. */
  const [found, setFound] = useState<BoxRecipe | null>(null);
  /** For screen readers: the packs, the verdict, or what a button has just done. */
  const [said, setSaid] = useState("");
  // The set whose packs were counted since something was last read out.
  const countedSet = useRef<number | undefined>(undefined);

  const nameRef = useRef<HTMLInputElement>(null);
  const savedRecipesRef = useRef<HTMLDivElement>(null);
  // Replaces "Stop sharing" once sharing has stopped, and takes its focus.
  const makeShareableRef = useRef<HTMLButtonElement>(null);
  // Always on the page, so it can take the focus of a button that goes away.
  const newRef = useRef<HTMLButtonElement>(null);
  const copyLinkRef = useRef<HTMLButtonElement>(null);
  // This page has the currency switch, and not the header. It is on screen
  // before it works.
  const currencyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => replayEarlyClicks(currencyRef.current), []);

  // The recipe as it is now, for code that runs after an await.
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  const latestNotice = useRef(notice);
  useEffect(() => {
    latestNotice.current = notice;
  }, [notice]);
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
    setNotice((current) => {
      const kept = keptIn(current);
      return kept.length > 0 ? { kept } : null;
    });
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
        unchanged: undefined,
      }));
      goOn();
    },
    [goOn]
  );

  /** Put another recipe in the form. Nothing that was said about the old one still holds. */
  const show = useCallback((next: RecipeDraft, nextNotice: Notice | null = null) => {
    formGeneration.current += 1;
    clearTimeout(flashTimer.current);
    // At once: on a slow device an answer can arrive before the next render, and
    // would take the form for the one before.
    latest.current = next;
    setDraft(next);
    setNotice(nextNotice);
    setProblem(null);
    setShared(null);
    setToDiscard(null);
    countedSet.current = undefined;
    setSaveStatus((status) => (status === "saving" ? status : "idle"));
    setCopyState("idle");
  }, []);

  // ---- The recipe in progress is kept in this browser ----

  // The code in the address; undefined until it has been read.
  const address = useRef<string | null | undefined>(undefined);
  // Set when the page has to find out what to show: at the start, after going
  // to another address, and for another account.
  const [lookup, setLookup] = useState<{ code: string | null } | null>(null);
  const lookedUp = useRef<{ lookup: typeof lookup; userId: string | null }>(null);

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
      const code = address.current;
      if (generation !== formGeneration.current || !code) return;
      const { current } = latest;
      const isWorking = isUnsaved(current.form) && !isCopy(current);
      const copies = draftsFor(code).filter(
        (other) => isCopy(other) && (other.ownerId === null || other.ownerId === current.ownerId)
      );
      if (answer.status === "found") {
        // Do not overwrite what the visitor typed meanwhile (review F116).
        if (isWorking) setShared({ status: "waiting", recipe: answer.recipe });
        else show(newDraft(formFromRecipe(answer.recipe), code));
        draftsInOtherTabs((elsewhere) => {
          for (const { id } of copies) if (!elsewhere.has(id)) clearDraft(id);
        });
      } else {
        // The copy from the last visit is better than nothing.
        if (copies.length > 0 && !isWorking && !isCopy(current)) show(copies[0], { restored: true });
        setShared(answer);
      }
    },
    [show]
  );

  // Once per lookup: what the visitor left unsaved, or else the shared recipe.
  // Once more when somebody signs in, for what waits for that account.
  useEffect(() => {
    if (!lookup) return;
    const isAgain = lookedUp.current?.lookup === lookup;
    if (isAgain && (userId === null || lookedUp.current?.userId === userId)) return;
    const { code } = lookup;
    const kept = draftsFor(code).filter((other) => code === null || !isCopy(other));
    // Whose they are shows only when we know who is here.
    if (sessionStatus === "unknown" && kept.some((other) => other.ownerId !== null)) return;
    lookedUp.current = { lookup, userId };
    const loadShared = () => {
      if (code === null || isAgain) return;
      const generation = formGeneration.current;
      setShared({ status: "loading" });
      void loadSharedRecipe(code).then((answer) => receiveShared(answer, generation));
    };
    const isOwn = ({ ownerId }: RecipeDraft) => ownerId === null || ownerId === userId;
    const own = kept.filter(isOwn);
    if (own.length === 0 && !isAgain) return loadShared();
    const generation = formGeneration.current;
    draftsInOtherTabs((elsewhere) => {
      if (hasLeft.current || generation !== formGeneration.current) return;
      const { id: shownId, form: shown } = latest.current;
      const free = own.filter(({ id }) => !elsewhere.has(id) && id !== shownId);
      if (isAgain) {
        // Into an empty form, unless the visitor has just put a recipe aside.
        const isEmpty = !isEdited(shown) && shown.packs.length === 0 && shown.id === undefined;
        const { replaced, kept: offered = [] } = latestNotice.current ?? {};
        // What somebody else left here when their session ended is not for this account.
        const notice = {
          ...latestNotice.current,
          replaced: replaced && isOwn(replaced) ? replaced : undefined,
          kept: offered.filter(isOwn),
        };
        if (isEmpty && free.length > 0 && keptIn(notice).length === 0) {
          show(free[0], { restored: true, kept: free.slice(1) });
        } else setNotice(withKept(notice, free));
      } else if (free.length === 0) {
        const other = own.find(({ id }) => elsewhere.has(id));
        if (code === null && other) setNotice({ elsewhere: nameOf(other.form) });
        loadShared();
      } else if (isEdited(shown)) {
        // The visitor was faster. Both recipes stay.
        setNotice({ kept: free });
        loadShared();
      } else {
        // A changed shared recipe stays with its link, also when it is found
        // here. Its owner can have changed it too, or stopped sharing it.
        show(free[0], { restored: true, kept: free.slice(1) });
        loadShared();
      }
    });
  }, [lookup, sessionStatus, userId, loadSharedRecipe, receiveShared, show]);

  // The form goes with the visitor who signs in, and stays when a session
  // ends by itself, which is when there is a notice. After signing out, here
  // or in another tab, nobody else gets to see it: it waits for its owner.
  // Asked for every draft: of two that follow each other at once (a double
  // click on New), the second would otherwise stay without an owner.
  const { id: draftId, ownerId } = draft;
  useEffect(() => {
    const isOthers =
      ownerId !== null &&
      (userId !== null ? ownerId !== userId : sessionStatus === "anonymous" && sessionNotice === null);
    if (isOthers) {
      const code = address.current ?? null;
      show(newDraft(EMPTY_FORM, code));
      // A question that was left open named a recipe of theirs.
      setRecipeToDelete(null);
      setConfirmStopSharing(false);
      setDialogError(null);
      setShared(code === null ? null : { status: "loading" });
      setLookup({ code });
    } else if (ownerId === null && userId !== null) {
      setDraft((current) => ({ ...current, ownerId: userId }));
    }
  }, [draftId, ownerId, userId, sessionStatus, sessionNotice, show]);

  // Depends on nothing but the recipe itself, so that nobody else's name and
  // no other address can get onto it.
  useEffect(() => {
    if (sharedCode === undefined || draft.id === "") return;
    if (isUnsaved(draft.form)) writeDraft(draft, sharedCode);
    else clearDraft(draft.id);
  }, [draft, sharedCode]);

  useEffect(() => {
    let release = holdDraft(draftId);
    // A page that waits behind the Back button does not show anything.
    const onHide = () => release();
    // Meanwhile another tab may have found the recipe and gone on with it. What
    // it has there now must not be replaced by the version of this page.
    const onShow = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) return;
      draftsInOtherTabs((elsewhere) => {
        const { current } = latest;
        if (hasLeft.current || current.id !== draftId) return;
        const kept = latestNotice.current?.kept;
        const stored = readDraft(draftId);
        const isGone = stored === null && isUnsaved(current.form) && canKeepDrafts();
        if (elsewhere.has(draftId) || isGone) {
          show(newDraft(EMPTY_FORM, address.current ?? null), { kept, elsewhere: nameOf(current.form) });
          return;
        }
        release = holdDraft(draftId);
        if (stored && contentOf(stored.form) !== contentOf(current.form)) {
          show(movedTo(address.current ?? null, stored), { restored: true, kept });
        }
      });
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      release();
    };
  }, [draftId, show]);

  // Also for a save that was sent before the visitor left this page and came back.
  const savingDraft = useRef<string | null>(null);
  useEffect(
    () =>
      onSaveSettled(({ draftId: savedId, saved }) => {
        setDraft((current) =>
          current.id === savedId
            ? {
                ...current,
                form: withSaved(current.form, saved),
                sharedCode: address.current ? current.sharedCode : null,
              }
            : current
        );
        setNotice((current) => {
          if (!current) return null;
          const { restored, replaced, kept = [], elsewhere } = current;
          /** What was changed after it was sent is still unsaved. */
          const update = (other: KeptRecipe): KeptRecipe[] => {
            if (other.id !== savedId) return [other];
            const form = withSaved(other.form, saved);
            return isEdited(form) ? [{ ...other, form, problem: undefined }] : [];
          };
          return {
            restored: restored && latest.current.id !== savedId,
            replaced: replaced && update(replaced)[0],
            kept: kept.flatMap(update),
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
    writeAfterRenewal(() => {
      if (address.current === null && !hasLeft.current) window.history.replaceState(null, "", PAGE);
    });
    // The link hid the visitor's own unsaved recipes.
    const generation = formGeneration.current;
    draftsInOtherTabs((elsewhere) => {
      if (hasLeft.current || generation !== formGeneration.current) return;
      const kept = draftsFor(null).filter(
        ({ id, ownerId: owner }) =>
          id !== latest.current.id &&
          id !== savingDraft.current &&
          !elsewhere.has(id) &&
          (owner === null || owner === userId)
      );
      setNotice((current) => withKept(current, kept));
    });
  };

  /**
   * Make room in the form. What the visitor would miss stays in this browser,
   * for `sharedCode`. Returns what to offer next to the recipe that comes.
   */
  const setAside = (sharedCode: string | null): Notice => {
    const current = latest.current;
    const { replaced, kept } = latestNotice.current ?? {};
    if (isWork(current.form)) writeDraft({ ...current, sharedCode });
    else clearDraft(current.id);
    // Still on its way to the account. handleSave says when it does not get there.
    if (savingDraft.current === current.id) return { replaced, kept };
    return isEdited(current.form) || isWork(current.form)
      ? { replaced: current, kept: keptIn(latestNotice.current) }
      : { replaced, kept };
  };

  /** Open a recipe that waits in this browser. What is in the form then waits too. */
  const openKept = (wanted: RecipeDraft) => {
    newRef.current?.focus();
    draftsInOtherTabs((elsewhere) => {
      const stored = elsewhere.has(wanted.id)
        ? null
        : (readDraft(wanted.id) ?? (canKeepDrafts() ? null : wanted));
      if (!stored) {
        setNotice((current) => ({
          ...without(current, wanted.id),
          elsewhere: nameOf(wanted.form),
        }));
        return;
      }
      const aside = without(setAside(latest.current.sharedCode), wanted.id);
      show(
        movedTo(address.current ?? null, stored),
        aside.replaced && !isWork(aside.replaced.form) ? aside : { kept: keptIn(aside) }
      );
    });
  };

  const bringBack = (replaced: RecipeDraft) => {
    if (isWork(replaced.form)) openKept(replaced);
    // Only a name or a price: this page still has it, the browser does not.
    else {
      newRef.current?.focus();
      show(
        movedTo(address.current ?? null, replaced),
        without(latestNotice.current, replaced.id)
      );
    }
  };

  const discard = ({ id, form: unwanted }: RecipeDraft) => {
    draftsInOtherTabs((elsewhere) => {
      // With the entry, so that the dialog does not give the focus back to it.
      setToDiscard(null);
      if (!elsewhere.has(id)) clearDraft(id);
      if (isUnconfirmed(unwanted)) reloadRecipes();
      setNotice((current) => ({
        ...without(current, id),
        elsewhere: elsewhere.has(id) ? nameOf(unwanted) : undefined,
      }));
    });
  };

  // ---- Currency ----

  // The switch in this page, in the header or in another tab.
  const [seenPreference, setSeenPreference] = useState(preferredCurrency);
  if (preferredCurrency !== seenPreference) {
    setSeenPreference(preferredCurrency);
    setForm((current) => withCurrency(current, preferredCurrency, exchangeRate));
    setProblem(null);
  }

  const handleCurrencyChange = (next: Currency) => {
    setCurrency(next);
    setForm((current) => withCurrency(current, next, exchangeRate));
    setProblem(null);
  };

  // ---- Open, new, save, share, delete ----

  const switchTo = (next: RecipeForm) => {
    const code = address.current ?? null;
    if (code !== null && next.shareCode === code) {
      // The visitor's own, at its own link.
      show(newDraft(next, code), setAside(code));
      return;
    }
    show(newDraft(next), setAside(null));
    leaveSharedLink();
  };

  /** Say why it did not work, and let the form go on from there. */
  const reportFailure = (failure: RecipeFailure | RecipeChanged, recipeId: number | undefined) => {
    if (failure.reason === "changed") {
      // The page asks as long as the form is not on top of that version.
      const { current } = failure;
      setFound(current);
      setForm((now) => ({
        ...now,
        id: current.id,
        shareCode: current.shareCode ?? null,
        updatedAt: undefined,
      }));
      return;
    }
    if (failure.reason === "gone" && latest.current.form.id === recipeId) {
      setForm(asNew);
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

  /** A save was answered, but the form shows another recipe by now. */
  const reportLeftRecipe = (sent: RecipeDraft, failure: RecipeFailure | RecipeChanged | null) => {
    const left = readDraft(sent.id) ?? (failure && !canKeepDrafts() ? sent : null);
    // Saved, or no longer for the eyes of who is here.
    if (!left || (left.ownerId !== null && left.ownerId !== latest.current.ownerId)) return;
    const isGone = failure?.reason === "gone";
    const kept: KeptRecipe = {
      ...left,
      form: isGone ? asNew(left.form) : left.form,
      problem:
        failure === null
          ? undefined
          : isGone
            ? "It was deleted in another tab or on another device."
            : failure.reason === "signedOut"
              ? "It was not saved, because you are no longer signed in."
              : failure.reason === "changed"
                ? `It was not saved. ${failure.message} Open it to choose which version to keep.`
                : `It was not saved. ${failure.message}`,
    };
    if (isGone) writeDraft(kept);
    setNotice((current) => withKept(without(current, kept.id), [kept]));
  };

  // One save or sharing change at a time: overlapping answers for the same
  // recipe could replace a new share code with an old one.
  const busy = saveStatus === "saving" || sharing;
  useFocusAfterBusy(busy);
  // The button that had the focus can also be gone: "Make shareable" when there
  // is a link, or all of them when the session has ended. The page learns of
  // that a moment after the answer, when `busy` has cleared already.
  const lastFocused = useRef<Element | null>(null);
  useEffect(() => {
    if (busy || !lastFocused.current || lastFocused.current.isConnected) return;
    lastFocused.current = null;
    if (document.activeElement === document.body) {
      (copyLinkRef.current ?? newRef.current)?.focus({ preventScroll: true });
    }
  }, [busy, userId]);

  /**
   * Save what was changed in `form`. When the recipe has changed elsewhere, it
   * goes on top of that version. The answer is "changed" when both changed the
   * same thing: then the visitor has to choose. The visitor's own shared recipe
   * is such a version too, also when the list that would tell is not here yet.
   */
  const saveOnTop = async (sent: RecipeForm): Promise<RecipeResult> => {
    let mine = sent;
    for (let tries = 0; tries < 3; tries += 1) {
      const recipe = recipeFromForm(mine, currency, exchangeRate);
      if (recipe === null) break;
      const link = startedFrom({ ...draft, form: mine });
      const result = await saveRecipe(recipe, mine.saveKey, changedParts(mine), link);
      if (result.ok || result.reason !== "changed") return result;
      const next = rebase(mine, result.current);
      if (next.clashes.length > 0) return result;
      mine = next.form;
    }
    return { ok: false, reason: "failed", message: NOT_SAVED };
  };

  /** `start`: the form, or what it becomes on top of a newer version. */
  const handleSave = async (start = form) => {
    const recipe = recipeFromForm(start, currency, exchangeRate);
    const refusal = formProblem(start, recipe);
    goOn();
    setProblem(refusal);
    if (refusal || !recipe) return;

    const saveKey = form.saveKey ?? crypto.randomUUID();
    // Without what `start` has from the newer version: the visitor has not seen that.
    const own = recipeFromForm(form, currency, exchangeRate) ?? recipe;
    setForm((current) => asSent(current, saveKey, own));
    clearTimeout(flashTimer.current);
    setCopyState("idle");
    setSaveStatus("saving");
    setSaid("");

    savingDraft.current = draftId;
    const sent = { ...draft, form: asSent(form, saveKey, own) };
    const result = await saveOnTop({ ...start, saveKey });
    if (result.ok) {
      settleSave({ draftId, saved: { recipe: result.recipe, sent: contentOf(form) } });
    }
    savingDraft.current = null;
    if (hasLeft.current) return;
    if (latest.current.id !== draftId) {
      setSaveStatus("idle");
      reportLeftRecipe(sent, result.ok ? null : result);
      return;
    }
    if (!result.ok) {
      setSaveStatus("idle");
      reportFailure(result, recipe.id);
      return;
    }
    // Asks at once when the visitor typed over what it has from another device.
    setFound(result.recipe);
    setSaveStatus("saved");
    setSaid("Recipe saved.");
    flashTimer.current = setTimeout(() => setSaveStatus("idle"), 2000);
    if (result.recipe.shareCode !== address.current) leaveSharedLink();
  };

  // Sharing can have changed since this form was kept, here or on another
  // device: the list knows. Without a list, or for a recipe that is further
  // down than it goes, the form has the last code we saw.
  const listed = savedRecipes.find((recipe) => recipe.id === form.id);
  const listIsWhole = !recipesLoading && !recipesError && remainingRecipes === 0;
  const shareCode =
    form.id === undefined ? null : listed || listIsWhole ? (listed?.shareCode ?? null) : form.shareCode;
  const shareUrl = shareCode
    ? `${typeof window === "undefined" ? "" : window.location.origin}${PAGE}?recipe=${shareCode}`
    : null;

  // ---- The same recipe, changed in another tab or on another device ----

  // From the visitor's own share link, that is the recipe that the link shows.
  const ownAt = (code: string | null | undefined) =>
    code ? savedRecipes.find((recipe) => recipe.shareCode === code) : undefined;
  const ownShared = ownAt(sharedCode);
  const inAccount =
    form.id === undefined
      ? ownAt(startedFrom(draft))
      : found?.id === form.id && !(listed && isNewer(listed, formFromRecipe(found)))
        ? found
        : listed;
  const isSaving = saveStatus === "saving";
  const newer = useMemo(
    () =>
      // The list learns of a save a moment before the form does.
      !isSaving && inAccount && isNewer(inAccount, form)
        ? { recipe: inAccount, ...rebase(form, inAccount) }
        : null,
    [form, inAccount, isSaving]
  );
  const isClash = newer !== null && newer.clashes.length > 0;
  // Nothing to ask: the form goes on from the newer version.
  if (newer && !isClash) {
    setDraft((current) => (current.form === form ? { ...current, form: newer.form } : current));
  }
  // Nothing to open for the owner whose changes are in the form already: the
  // form knows its own link. Whether any other one is their own shows only when
  // their list is there.
  const isInForm =
    form.id !== undefined && (ownShared ? form.id === ownShared.id : form.shareCode === sharedCode);
  const sharedToOffer: SharedRecipe | null =
    shared?.status !== "waiting"
      ? shared
      : isInForm
        ? null
        : ownShared
          ? { ...shared, recipe: ownShared }
          : checkingSession || (userId !== null && recipesLoading)
            ? { status: "loading" }
            : shared;

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    setSaid("");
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
    if (copied) setSaid("Link copied.");
    if (copied) flashTimer.current = setTimeout(() => setCopyState("idle"), 2000);
  };

  const handleSetSharing = async (makePublic: boolean) => {
    const recipeId = form.id;
    if (recipeId === undefined) return;
    setSharing(true);
    setProblem(null);
    setDialogError(null);
    setSaid("");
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
      setSaid(makePublic ? "This recipe is shared. You can copy its link." : "Sharing stopped.");
      setForm((current) => ({ ...current, shareCode: result.recipe.shareCode ?? null }));
      // The address was its link, which opens nothing any more.
      if (!makePublic) leaveSharedLink();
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
      const { replaced, kept } = latestNotice.current ?? {};
      show(newDraft(EMPTY_FORM), { replaced, kept });
      leaveSharedLink();
    }
  };

  const closeDialog = () => {
    setConfirmStopSharing(false);
    setRecipeToDelete(null);
    setToDiscard(null);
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
  // Counted as zero, they would give a verdict on another box.
  const refused = [
    ...(isRefused(form.retail) ? ["retail price"] : []),
    ...(isRefused(form.promo) ? ["promo value"] : []),
  ].join(" and the ");
  const navResult = useMemo(
    () =>
      promoValue === null || retailPrice === null || refused
        ? null
        : calculateNav(packs, promoValue, retailPrice, getPackPrice, convertPrice),
    [packs, promoValue, retailPrice, refused, getPackPrice, convertPrice]
  );

  // calculateNav refuses to value a recipe containing an unpriced pack. Say so,
  // otherwise the results panel just silently fails to appear.
  const pricesReady = !prices.loading && !prices.error;
  const unpricedPacks = pricesReady
    ? packs.filter((pack) => getPackPrice(pack.setId) === null)
    : [];

  const noPrice =
    unpricedPacks.length > 0 &&
    `there is no current price for ${unpricedPacks.map((pack) => pack.setName).join(", ")}.`;

  const unconverted = [
    ...(retailPrice === null ? [`the retail price of ${typedMoney(form.retail)}`] : []),
    ...(promoValue === null ? [`the promo value of ${typedMoney(form.promo)}`] : []),
  ].join(" and ");
  const noRate =
    unconverted &&
    `We could not get the exchange rate, so we cannot convert ${unconverted}. Enter it in ${currency}, or try again later.`;
  const noRetailPrice =
    packs.length > 0 &&
    retailPrice === 0 &&
    !refused &&
    !noPrice &&
    "Enter the retail price to see whether this box is a good deal.";

  // Read out: the packs that were counted, and the verdict when it is another
  // one. When it went away, why. An amount that was refused says so itself.
  const verdict = navResult ? verdictText(navResult) : "";
  const whyNoVerdict = (noPrice && `NAV unavailable: ${noPrice}`) || noRate || noRetailPrice || "";
  const verdictSaid = useRef("");
  useEffect(() => {
    const timer = setTimeout(() => {
      const counted = packs.find((pack) => pack.setId === countedSet.current);
      countedSet.current = undefined;
      const parts = counted
        ? [`${counted.setName}: ${formatInteger(counted.quantity)} ${counted.quantity === 1 ? "pack" : "packs"}.`]
        : [];
      if (verdict !== verdictSaid.current) {
        parts.push(verdict || whyNoVerdict);
        verdictSaid.current = verdict;
      }
      if (parts.length > 0) setSaid(parts.join(" ").trim());
    }, SAY_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [packs, verdict, whyNoVerdict]);

  // "Your recipe stays in this browser for 30 days", also a shared one that was not changed.
  // For every link to signing in or up: this page, the header and the footer have some.
  useEffect(() => {
    if (userId !== null || form.packs.length === 0 || form.id !== undefined || isUnsaved(form)) {
      return;
    }
    const keep = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href^="/auth/"]')) {
        writeDraft({ ...draft, form: { ...form, baseline: "" }, unchanged: true }, sharedCode);
      }
    };
    document.addEventListener("click", keep, true);
    return () => document.removeEventListener("click", keep, true);
  }, [userId, draft, form, sharedCode]);

  const thisPage = sharedCode ? `${PAGE}?recipe=${sharedCode}` : PAGE;
  const loginPath = loginPathWithNext(thisPage);
  const signupPath = signupPathWithNext(thisPage);
  const hasUnsavedChanges = userId !== null && form.id !== undefined && edited;

  useEarlyInput(nameRef, (name) => edit((current) => ({ ...current, name })));

  return (
    <div
      data-personal={edited || savedRecipes.length > 0 || undefined}
      className="max-w-4xl mx-auto space-y-6"
      onFocus={(event) => (lastFocused.current = event.target)}
    >
      <Suspense fallback={null}>
        <SharedCodeSignal onCode={handleSharedCode} />
      </Suspense>

      {/* Always on the page: a screen reader reads out what changes in it. */}
      <p aria-live="polite" className="sr-only">
        {said}
      </p>

      {/* Currency Selector */}
      <div ref={currencyRef}>
        <EarlyClickRecorder />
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
            className="min-w-0 flex-1 text-lg font-semibold bg-transparent border-b-2 border-transparent hover:border-slate-300 focus:border-[var(--pf-pokeblue)] focus:outline-hidden py-1 text-slate-900 transition-colors"
            aria-label="Recipe name"
            placeholder="Recipe name…"
          />
          <div className={`${SAVE_ROW} ${shareCode ? "flex-wrap" : ""}`}>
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
            {userId !== null && form.id !== undefined && !shareCode && (
              <button
                type="button"
                ref={makeShareableRef}
                onClick={() => void handleSetSharing(true)}
                disabled={busy}
                title="Anyone with the link can view the last saved version of this recipe"
                aria-label={sharing ? undefined : "Make shareable"}
                className={`${SECONDARY_BUTTON} ${BESIDE_SAVE} min-w-0 wrap-anywhere max-sm:px-2`}
              >
                {sharing ? "Sharing…" : <>Make share<wbr />able</>}
              </button>
            )}
            {userId !== null && shareCode && (
              <>
                <button
                  type="button"
                  ref={copyLinkRef}
                  onClick={() => void handleCopyShareLink()}
                  className={`${SECONDARY_BUTTON} ${BESIDE_SAVE}`}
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
                  className={`${SECONDARY_BUTTON} ${BESIDE_SAVE}`}
                >
                  Stop sharing
                </button>
              </>
            )}
            <button
              type="button"
              ref={newRef}
              onClick={() => switchTo(EMPTY_FORM)}
              className={SECONDARY_BUTTON}
            >
              New
            </button>
          </div>
        </div>

        {isClash && (
          <div role="alert" className="space-y-2 text-sm font-medium text-amber-800">
            <p>
              {`This recipe was changed in another tab or on another device after you opened it. The newer version has ${otherParts(newer.clashes)}.`}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  // These buttons go away.
                  newRef.current?.focus();
                  switchTo(formFromRecipe(newer.recipe));
                }}
                className={SECONDARY_BUTTON}
              >
                Open the newer version
              </button>
              <button
                type="button"
                onClick={() => {
                  newRef.current?.focus();
                  void handleSave(newer.form);
                }}
                disabled={busy}
                className={SECONDARY_BUTTON}
              >
                Save mine anyway
              </button>
            </div>
          </div>
        )}
        {hasUnsavedChanges && !isClash && (
          <p role="status" className="text-sm font-medium text-amber-800">
            {shareCode
              ? "Unsaved changes. Your share link shows the last saved version until you click Update."
              : "Unsaved changes."}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-sm text-rose-600">
            {problem}
          </p>
        )}
        {notice?.restored && (
          <p role="status" className="text-sm text-slate-600">
            <span>
              {isCopy(draft)
                ? "This is the shared recipe as it was on your last visit."
                : "We kept the recipe you were working on."}
            </span>{" "}
            {userId !== null && !isClash && (
              <span>
                {isUnconfirmed(form)
                  ? "Your last save was not confirmed. Click Save to make sure it is in your account."
                  : `Click ${form.id === undefined ? "Save" : "Update"} to keep it in your account.`}
              </span>
            )}
          </p>
        )}
        {notice?.replaced && (
          <p role="status" className="text-sm text-slate-600 break-words">
            <span>
              {isUnconfirmed(notice.replaced.form)
                ? `Your last save of “${nameOf(notice.replaced.form)}” was not confirmed.`
                : `Your changes to “${nameOf(notice.replaced.form)}” were not saved.`}
            </span>{" "}
            <button
              type="button"
              onClick={() => {
                if (notice.replaced) bringBack(notice.replaced);
              }}
              className={LINK_BUTTON}
            >
              {isUnconfirmed(notice.replaced.form) ? "Bring it back" : "Bring them back"}
            </button>
          </p>
        )}
        {notice?.elsewhere && (
          <p role="status" className="text-sm text-slate-600 break-words">
            {`Your recipe “${notice.elsewhere}” is open in another tab, or was saved or removed there.`}
          </p>
        )}
        {notice?.kept && notice.kept.length > 0 && (
          <div role="status" className="text-sm text-slate-600 break-words">
            <p>
              {notice.kept.length === 1
                ? "You also have an unsaved recipe in this browser:"
                : "You also have unsaved recipes in this browser:"}
            </p>
            <ul className="mt-1 space-y-1">
              {notice.kept.map((other) => (
                <li key={other.id}>
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => openKept(other)}
                      className={`min-w-0 break-words text-left ${LINK_BUTTON}`}
                    >
                      {nameOf(other.form)}
                    </button>
                    <button
                      type="button"
                      onClick={() => setToDiscard(other)}
                      aria-label={`Discard ${nameOf(other.form)}`}
                      className="shrink-0 underline hover:text-slate-900"
                    >
                      Discard
                    </button>
                  </div>
                  {other.problem && (
                    <p role="alert" className="text-rose-600">
                      {other.problem}
                    </p>
                  )}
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
          shared={sharedToOffer}
          isRestored={notice?.restored === true}
          onRetry={() => {
            if (!sharedCode) return;
            newRef.current?.focus();
            const generation = formGeneration.current;
            setShared({ status: "loading" });
            void loadSharedRecipe(sharedCode).then((answer) => receiveShared(answer, generation));
          }}
          onOpen={(recipe) => {
            // From now on the link stands for the shared recipe again.
            newRef.current?.focus();
            const aside = setAside(null);
            show(newDraft(formFromRecipe(recipe), sharedCode), aside);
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
                To save or share,{" "}
                <Link href={signupPath} className={LINK_BUTTON}>
                  sign up
                </Link>{" "}
                for free or sign in. Your recipe stays in this browser for 30 days.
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
        onChange={(change, countedSetId) => {
          if (countedSetId !== undefined) {
            countedSet.current = countedSetId;
            // The same words again are only heard when they were gone before.
            setSaid("");
          }
          edit((current) => ({ ...current, packs: change(current.packs) }));
        }}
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

      {noPrice && (
        <div className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          <span className="font-medium text-slate-900">NAV unavailable:</span>{" "}
          <span>
            {unpricedPacks.length === 1
              ? `${noPrice} Valuing it at zero would understate the box. Remove it and add what it is worth to Promo / Extras instead.`
              : `${noPrice} Valuing them at zero would understate the box. Remove them and add what they are worth to Promo / Extras instead.`}
          </span>
        </div>
      )}
      {noRate && <p className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">{noRate}</p>}
      {packs.length > 0 && refused && (
        <p className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">
          {`Correct the ${refused} to see the result.`}
        </p>
      )}
      {noRetailPrice && (
        <p className="bg-white rounded-xl shadow-sm p-5 text-sm text-slate-600">{noRetailPrice}</p>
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
            {`“${recipeToDelete.name}” will be deleted for good.${
              recipeToDelete.shareCode ? " Its share link will stop working." : ""
            }`}
          </p>
        </ConfirmDialog>
      )}
      {toDiscard && (
        <ConfirmDialog
          title={toDiscard.form.id === undefined ? "Discard this recipe?" : "Discard these changes?"}
          confirmLabel={toDiscard.form.id === undefined ? "Discard recipe" : "Discard changes"}
          tone="danger"
          fallbackFocusRef={newRef}
          onConfirm={() => discard(toDiscard)}
          onDismiss={closeDialog}
        >
          <p className="break-words">
            {isUnconfirmed(toDiscard.form)
              ? `Your last save of “${nameOf(toDiscard.form)}” was not confirmed, so a copy may be in your account. What is in this browser will be gone for good.`
              : toDiscard.form.id === undefined
                ? `“${nameOf(toDiscard.form)}” is only in this browser. It will be gone for good.`
                : `Your changes to “${nameOf(toDiscard.form)}” are only in this browser. The saved recipe in your account stays as it is.`}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function SharedRecipeStatus({
  shared,
  isRestored,
  onRetry,
  onOpen,
}: {
  shared: SharedRecipe | null;
  /** The page has just said that it kept the visitor's recipe. */
  isRestored: boolean;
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
      {shared.status === "loading" && <span>Loading the shared recipe…</span>}
      {shared.status === "missing" && <span>This shared recipe link is invalid or is no longer shared.</span>}
      {shared.status === "waiting" && (
        <>
          <span>
            {`The shared recipe “${shared.recipe.name}” is ready.${isRestored ? "" : " We kept what you had started."}`}
          </span>{" "}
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
