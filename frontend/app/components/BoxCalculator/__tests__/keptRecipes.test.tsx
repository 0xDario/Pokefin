// What becomes of a recipe that is not saved yet: every way to leave it, and
// every way to find it again.
import { act, fireEvent, render, screen } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";
import { currencyWrapper } from "../../../lib/testing/currency";

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useSearchParams: () => mockSearch }));

const auth: { user: { id: string } | null; sessionStatus: string; sessionNotice: string | null; loading: boolean } = {
  user: null,
  sessionStatus: "unknown",
  sessionNotice: null,
  loading: false,
};
/** null: the session ended by itself, or `onPurpose`, in this tab or in another one. */
const signedIn = (id: string | null, onPurpose = false) => {
  auth.user = id === null ? null : { id };
  auth.sessionStatus = id === null ? "anonymous" : "authenticated";
  auth.sessionNotice = id === null && !onPurpose ? "session_ended" : null;
};
const checkingSession = () => Object.assign(auth, { user: null, sessionStatus: "unknown" });
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => auth }));
jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn(() => Promise.resolve(null)),
}));
const mockPrices = {
  sets: [{ id: 7, name: "Surging Sparks", code: "SSP", releaseDate: "2024-11-08" }],
  untracked: [],
  loading: false,
  error: false,
  reload: jest.fn(),
  getPackPrice: () => 5,
};
jest.mock("../hooks/useBoosterBoxPrices", () => ({ useBoosterPackPrices: () => mockPrices }));

const SAVED: BoxRecipe = {
  id: 3,
  name: "Saved box",
  retailPrice: 150,
  promoValue: 0,
  currency: "CAD",
  packs: [{ id: "p1", setId: 7, quantity: 2 }],
  shareCode: null,
  isPublic: false,
};
const hook = {
  savedRecipes: [SAVED],
  remainingRecipes: 0,
  recipesLoading: false,
  recipesError: false,
  reloadRecipes: jest.fn(),
  loadMoreRecipes: jest.fn(),
  loadingMore: false,
  loadMoreFailed: false,
  saveRecipe: jest.fn(),
  setRecipeSharing: jest.fn(),
  deleteRecipe: jest.fn(),
  loadSharedRecipe: jest.fn(),
};
jest.mock("../hooks/useBoxRecipes", () => ({ useBoxRecipes: () => hook }));

const CODE = "e".repeat(32);
const THEIRS = { status: "found", recipe: { ...SAVED, id: undefined, name: "Theirs" } };
const EMPTY = "My Collection Box";
const failed = { ok: false, reason: "failed", message: "It did not work." };

const goTo = (code: string | null) => {
  mockSearch = new URLSearchParams(code ? `recipe=${code}` : "");
};
const name = () => screen.getByLabelText("Recipe name");
const retail = () => screen.getByLabelText(/^Retail/);
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const click = (label: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: label }));
  });
/** navigator.locks.request, which grants every lock at once. */
const request = async (_name: string, ...rest: unknown[]) => (rest.at(-1) as () => Promise<unknown>)();
const settle = () => act(async () => {});
const addPack = () => {
  fireEvent.change(screen.getByLabelText("Booster pack set"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Add Packs" }));
};
const build = (title: string) => {
  type(name(), title);
  addPack();
};
async function visit(code: string | null = null) {
  goTo(code);
  const page = render(<BoxCalculator />);
  await settle();
  return page;
}
const pendingSave = () => {
  let resolve!: (answer: unknown) => void;
  hook.saveRecipe.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  return (answer: unknown) => act(async () => resolve(answer));
};

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/box-calculator");
  hook.loadSharedRecipe.mockResolvedValue(THEIRS);
  signedIn("u1");
  goTo(null);
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("a save whose answer comes late or never", () => {
  it("is tried again with the same key after a reload, and says that it was not confirmed", async () => {
    hook.saveRecipe.mockResolvedValue(failed);
    const page = await visit();
    build("Lost answer");
    await click("Save");
    page.unmount();
    await visit();
    expect(name()).toHaveValue("Lost answer");
    expect(screen.getByText(/Your last save was not confirmed/)).toBeInTheDocument();
    await click("Save");
    const [first, second] = hook.saveRecipe.mock.calls.map((call) => call[1]);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
  });

  it("also for a shared recipe that was saved as it is", async () => {
    hook.saveRecipe.mockResolvedValue(failed);
    const page = await visit(CODE);
    await click("Save");
    page.unmount();
    await visit(CODE);
    await click("Save");
    const [first, second] = hook.saveRecipe.mock.calls.map((call) => call[1]);
    expect(second).toBe(first);
  });

  it("leaves nothing unsaved behind when the page was left before the answer", async () => {
    const answer = pendingSave();
    const page = await visit();
    build("Leaver");
    await click("Save");
    page.unmount();
    window.history.replaceState(null, "", "/prices");
    await answer({ ok: true, recipe: { ...SAVED, name: "Leaver" } });
    expect(window.location.pathname).toBe("/prices");
    await visit();
    expect(name()).toHaveValue(EMPTY);
  });

  it("does not pull a visitor back who left a shared link before the answer", async () => {
    const answer = pendingSave();
    const page = await visit(CODE);
    await click("Save");
    page.unmount();
    window.history.replaceState(null, "", "/prices");
    await answer({ ok: true, recipe: { ...SAVED, name: "Theirs" } });
    expect(window.location.pathname).toBe("/prices");
  });

  it("reaches the page also when the visitor is back before it", async () => {
    const answer = pendingSave();
    const page = await visit();
    build("Leaver");
    await click("Save");
    page.unmount();
    await visit();
    expect(name()).toHaveValue("Leaver");
    await answer({ ok: true, recipe: { ...SAVED, id: 9, name: "Leaver" } });
    expect(screen.queryByText(/We kept the recipe/)).toBeNull();
    expect(screen.getByRole("button", { name: "Make shareable" })).toBeInTheDocument();
    expect(hook.reloadRecipes).toHaveBeenCalled();
  });

  it("keeps what was typed after Save, as a change to the saved recipe", async () => {
    const answer = pendingSave();
    const page = await visit();
    build("Leaver");
    await click("Save");
    type(retail(), "61");
    page.unmount();
    await answer({ ok: true, recipe: { ...SAVED, id: 9, name: "Leaver" } });
    await visit();
    expect(retail()).toHaveValue("61");
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
  });
});

describe("a save that fails after the visitor went on to another recipe", () => {
  const lost = { ok: false, reason: "failed", message: "Check your connection and try again." };
  const goOnTo = async (label: string) => {
    if (label === "Saved box") fireEvent.click(screen.getByText(/Show saved recipes/));
    await click(label === "Saved box" ? /^Saved box/ : label);
    type(retail(), "12");
  };

  it.each(["New", "Saved box"])("says so by name and keeps the recipe, after %s", async (label) => {
    const answer = pendingSave();
    await visit();
    build("Hard work");
    await click("Save");
    await goOnTo(label);
    // Nothing is wrong yet.
    expect(screen.queryByText(/Hard work/)).toBeNull();
    await answer(lost);
    expect(screen.getByRole("alert")).toHaveTextContent(/It was not saved\. Check your connection/);
    // It is still said when the visitor types on.
    type(retail(), "13");
    expect(screen.getByRole("alert")).toHaveTextContent(/It was not saved/);
    await click("Hard work");
    expect(name()).toHaveValue("Hard work");
    expect(screen.queryByRole("alert")).toBeNull();
    // The same recipe, not a copy.
    hook.saveRecipe.mockResolvedValue(failed);
    await click("Save");
    expect(hook.saveRecipe.mock.calls[1][1]).toBe(hook.saveRecipe.mock.calls[0][1]);
  });

  it("also for a shared recipe that was saved as it is", async () => {
    const answer = pendingSave();
    const page = await visit(CODE);
    await click("Save");
    await click("New");
    await answer(lost);
    expect(screen.getByRole("button", { name: "Theirs" })).toBeInTheDocument();
    page.unmount();
    await visit();
    expect(name()).toHaveValue("Theirs");
  });

  it("offers a recipe that was deleted elsewhere as a new one", async () => {
    await visit();
    fireEvent.click(screen.getByText(/Show saved recipes/));
    await click(/^Saved box/);
    type(retail(), "80");
    const answer = pendingSave();
    await click("Update");
    await click("New");
    await answer({ ok: false, reason: "gone", message: "" });
    expect(screen.getByRole("alert")).toHaveTextContent(/deleted in another tab or on another device/);
    await click("Saved box");
    expect(retail()).toHaveValue("80");
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("says nothing when it worked, but offers what was changed after Save", async () => {
    let answer = pendingSave();
    await visit();
    build("Quick");
    await click("Save");
    await click("New");
    await answer({ ok: true, recipe: { ...SAVED, id: 9, name: "Quick" } });
    expect(screen.queryByText(/Quick/)).toBeNull();
    build("Changed");
    answer = pendingSave();
    await click("Save");
    type(retail(), "61");
    await click("New");
    await answer({ ok: true, recipe: { ...SAVED, id: 10, name: "Changed" } });
    await click("Changed");
    expect(retail()).toHaveValue("61");
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
  });

  it("does not tell the next account about it", async () => {
    const answer = pendingSave();
    const page = await visit();
    build("Hard work");
    await click("Save");
    signedIn("u2");
    page.rerender(<BoxCalculator />);
    await settle();
    await answer(lost);
    expect(screen.queryByText(/Hard work/)).toBeNull();
  });

  it("keeps it on the page when the browser stores nothing", async () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const answer = pendingSave();
    await visit();
    build("Hard work");
    await click("Save");
    await click("New");
    await answer(lost);
    await click("Hard work");
    expect(name()).toHaveValue("Hard work");
  });
});

describe("unsaved work stays when the visitor opens another recipe", () => {
  it("and New is clicked twice", async () => {
    await visit();
    build("Ten minutes of work");
    await click("New");
    await click("New");
    await click("Bring them back");
    expect(name()).toHaveValue("Ten minutes of work");
  });

  it("and two saved recipes are compared", async () => {
    hook.savedRecipes = [SAVED, { ...SAVED, id: 4, name: "Second box" }];
    await visit();
    build("Unsaved work");
    fireEvent.click(screen.getByText(/Show saved recipes/));
    await click(/^Saved box/);
    await click(/^Second box/);
    expect(name()).toHaveValue("Second box");
    await click("Bring them back");
    expect(name()).toHaveValue("Unsaved work");
    hook.savedRecipes = [SAVED];
  });

  it("and the page is reloaded", async () => {
    const page = await visit();
    build("Work C");
    await click("New");
    page.unmount();
    await visit();
    expect(name()).toHaveValue("Work C");
  });

  it("and the visitor builds the next one", async () => {
    await visit();
    build("First");
    await click("New");
    build("Second");
    await click("New");
    build("Third");
    await click("First");
    expect(name()).toHaveValue("First");
    expect(screen.getByRole("button", { name: "Second" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Third" })).toBeInTheDocument();
  });

  it("until it is discarded, which asks first", async () => {
    const page = await visit();
    build("First");
    await click("New");
    type(retail(), "5");
    await click("Discard First");
    await click("Cancel");
    expect(screen.getByRole("button", { name: "First" })).toBeInTheDocument();
    await click("Discard First");
    await click("Discard recipe");
    expect(screen.queryByText(/First/)).toBeNull();
    page.unmount();
    window.sessionStorage.clear();
    await visit();
    expect(name()).toHaveValue(EMPTY);
    expect(screen.queryByText(/First/)).toBeNull();
  });
});

describe("discarding and reopening", () => {
  it("does not claim that a recipe is only here when its save was not confirmed", async () => {
    hook.saveRecipe.mockResolvedValue(failed);
    await visit();
    build("Lost one");
    await click("Save");
    await click("New");
    expect(screen.queryByText(/were not saved/)).toBeNull();
    expect(screen.getByText(/Your last save of .Lost one. was not confirmed/)).toBeInTheDocument();
    type(retail(), "5");
    await click("Discard Lost one");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/was not confirmed, so a copy may be in your account/);
    expect(dialog).not.toHaveTextContent(/only in this browser/);
    await click("Discard recipe");
    expect(hook.reloadRecipes).toHaveBeenCalled();
  });

  it("leaves the focus on New", async () => {
    await visit();
    build("First");
    screen.getByRole("button", { name: "New" }).focus();
    await click("New");
    screen.getByRole("button", { name: "Bring them back" }).focus();
    await click("Bring them back");
    expect(screen.getByRole("button", { name: "New" })).toHaveFocus();
    await click("New");
    type(retail(), "5");
    screen.getByRole("button", { name: "Discard First" }).focus();
    await click("Discard First");
    await click("Discard recipe");
    expect(screen.getByRole("button", { name: "New" })).toHaveFocus();
  });

  it("does not leave the name in a dialog when its owner signs out", async () => {
    const page = await visit();
    build("Secret stash");
    await click("New");
    type(retail(), "5");
    await click("Discard Secret stash");
    signedIn(null, true);
    page.rerender(<BoxCalculator />);
    await settle();
    expect(screen.queryByText(/Secret stash/)).toBeNull();
  });
});

describe("typing before the kept recipe is back", () => {
  it("offers the kept one, also while the visitor types on", async () => {
    const page = await visit();
    build("Big work");
    page.unmount();
    checkingSession();
    const back = await visit();
    type(retail(), "9");
    signedIn("u1");
    back.rerender(<BoxCalculator />);
    await settle();
    type(retail(), "95");
    expect(retail()).toHaveValue("95");
    await click("Big work");
    expect(name()).toHaveValue("Big work");
    expect(retail()).toHaveValue("");
  });

  it("does not lose it when the offer is not used", async () => {
    const page = await visit();
    build("Big work");
    page.unmount();
    checkingSession();
    const back = await visit();
    type(retail(), "9");
    back.unmount();
    signedIn("u1");
    await visit();
    expect(retail()).toHaveValue("9");
    await click("Big work");
    expect(name()).toHaveValue("Big work");
  });
});

describe("a shared link does not touch the visitor's own recipe", () => {
  const ownThenLink = async () => {
    signedIn(null);
    const page = await visit();
    build("My own work");
    page.unmount();
    return visit(CODE);
  };
  const goHome = async (page: ReturnType<typeof render>) => {
    goTo(null);
    page.rerender(<BoxCalculator />);
    await settle();
  };

  it("when it is changed and left through the menu", async () => {
    const page = await ownThenLink();
    type(retail(), "70");
    await goHome(page);
    expect(name()).toHaveValue("My own work");
    // The changed one is not lost either.
    await click("Theirs");
    expect(retail()).toHaveValue("70");
    await click("My own work");
    expect(name()).toHaveValue("My own work");
  });

  it("when it is only looked at and left through the menu", async () => {
    const page = await ownThenLink();
    await goHome(page);
    expect(name()).toHaveValue("My own work");
  });

  it("and Back shows the changes again, also without an own recipe", async () => {
    signedIn(null);
    const page = await visit(CODE);
    type(retail(), "70");
    await goHome(page);
    expect(retail()).toHaveValue("70");
    goTo(CODE);
    page.rerender(<BoxCalculator />);
    await settle();
    expect(retail()).toHaveValue("70");
    expect(screen.getByText(/We kept the recipe you were working on/)).toBeInTheDocument();
  });

  it("and is the shared recipe again after New, or once the changed one is saved", async () => {
    let page = await visit(CODE);
    type(retail(), "70");
    await click("New");
    page.unmount();
    page = await visit(CODE);
    expect(retail()).toHaveValue("150");
    page.unmount();
    page = await visit();
    expect(retail()).toHaveValue("70");
    hook.saveRecipe.mockResolvedValue({ ok: true, recipe: { ...SAVED, id: 9, name: "Theirs" } });
    await click("Save");
    type(retail(), "72");
    page.unmount();
    await visit(CODE);
    expect(retail()).toHaveValue("150");
  });

  it("when New is clicked", async () => {
    const page = await ownThenLink();
    await click("New");
    expect(name()).toHaveValue(EMPTY);
    type(retail(), "5");
    page.unmount();
    await visit();
    await click("My own work");
    expect(name()).toHaveValue("My own work");
  });

  it("when a copy of it is saved and changed", async () => {
    await ownThenLink();
    signedIn("u1");
    hook.saveRecipe.mockResolvedValue({ ok: true, recipe: { ...SAVED, id: 9, name: "Theirs" } });
    // The button appears with the session.
    fireEvent.change(retail(), { target: { value: "71" } });
    await click("Save");
    type(retail(), "72");
    await click("My own work");
    expect(name()).toHaveValue("My own work");
  });

  it("drops the answer of a link that was already left", async () => {
    let resolve!: (answer: unknown) => void;
    hook.loadSharedRecipe.mockReturnValue(new Promise((r) => { resolve = r; }));
    const page = await visit(CODE);
    await goHome(page);
    await act(async () => resolve(THEIRS));
    expect(name()).toHaveValue(EMPTY);
    expect(screen.queryByText(/shared recipe/)).toBeNull();
  });
});

describe("a shared recipe that a visitor changed before signing up", () => {
  it("is not replaced by the shared one when that arrives before the next render", async () => {
    signedIn(null);
    const page = await visit(CODE);
    type(retail(), "66");
    page.unmount();
    const answers: Array<() => void> = [];
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request, query: () => new Promise((r) => { answers.push(() => r({ held: [] })); }) },
    });
    try {
      await visit(CODE);
      // React draws at the end of act(), after both answers.
      await act(async () => {
        answers.shift()!();
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
      });
      expect(retail()).toHaveValue("66");
      expect(screen.getByText(/The shared recipe “Theirs” is ready/)).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    }
  });

  it("says that a shared recipe is another one only when the visitor's own list is there", async () => {
    signedIn("u1");
    const own = { ...SAVED, shareCode: CODE, isPublic: true };
    Object.assign(hook, { savedRecipes: [own] });
    hook.loadSharedRecipe.mockResolvedValue({ status: "found", recipe: { ...own, id: undefined } });
    const page = await visit(CODE);
    type(retail(), "66");
    page.unmount();
    Object.assign(hook, { savedRecipes: [], recipesLoading: true });
    try {
      await visit(CODE);
      expect(retail()).toHaveValue("66");
      expect(screen.queryByText(/The shared recipe/)).toBeNull();
    } finally {
      Object.assign(hook, { savedRecipes: [SAVED], recipesLoading: false });
    }
  });

  it("is on the plain page afterwards", async () => {
    signedIn(null);
    const page = await visit(CODE);
    type(retail(), "66");
    page.unmount();
    signedIn("u1");
    await visit();
    expect(name()).toHaveValue("Theirs");
    expect(retail()).toHaveValue("66");
    expect(screen.getByText(/We kept the recipe you were working on/)).toBeInTheDocument();
  });

  it.each(["sign up", "Sign in to save", "Sign Up in the header"])("stays too when nothing was changed, after %s", async (label) => {
    signedIn(null);
    const header = document.body.appendChild(document.createElement("header"));
    header.innerHTML = '<a href="/auth/signup"><span>Sign Up in the header</span></a>';
    header.addEventListener("click", (event) => event.preventDefault());
    const page = await visit(CODE);
    fireEvent.click(screen.getByText(label));
    header.remove();
    page.unmount();
    signedIn("u1");
    await visit();
    expect(name()).toHaveValue("Theirs");
    expect(screen.getByText(/as it was on your last visit/)).toBeInTheDocument();
  });

  describe("and that was not changed", () => {
    const NEWER = { status: "found", recipe: { ...THEIRS.recipe, retailPrice: 99 } };
    const lookAndSignIn = async () => {
      signedIn(null);
      const page = await visit(CODE);
      fireEvent.click(screen.getByText("Sign in to save"));
      page.unmount();
    };

    it.each([null, "u1"])("is the owner's current one at its link, for %p", async (id) => {
      await lookAndSignIn();
      hook.loadSharedRecipe.mockResolvedValue(NEWER);
      signedIn(id);
      const page = await visit(CODE);
      expect(retail()).toHaveValue("99");
      expect(screen.queryByText(/We kept/)).toBeNull();
      page.unmount();
      // The old copy is of no use any more.
      await visit();
      expect(name()).toHaveValue(EMPTY);
    });

    it("is still there when it is no longer shared, which the page says", async () => {
      await lookAndSignIn();
      hook.loadSharedRecipe.mockResolvedValue({ status: "missing" });
      await visit(CODE);
      expect(retail()).toHaveValue("150");
      expect(screen.getByText(/as it was on your last visit/)).toBeInTheDocument();
      expect(screen.getByText(/invalid or is no longer shared/)).toBeInTheDocument();
    });

    it("makes room for the current one when trying again works", async () => {
      await lookAndSignIn();
      hook.loadSharedRecipe.mockResolvedValueOnce({ status: "failed" }).mockResolvedValue(NEWER);
      await visit(CODE);
      expect(retail()).toHaveValue("150");
      await click("Try again");
      expect(retail()).toHaveValue("99");
    });

    it("counts as the visitor's work once it is changed or sent to be saved", async () => {
      await lookAndSignIn();
      signedIn("u1");
      let page = await visit();
      hook.saveRecipe.mockResolvedValue(failed);
      await click("Save");
      page.unmount();
      page = await visit(CODE);
      expect(screen.getByText(/Your last save was not confirmed/)).toBeInTheDocument();
      type(retail(), "70");
      page.unmount();
      await visit(CODE);
      expect(retail()).toHaveValue("70");
    });
  });

  it("offers the current shared one next to the changes", async () => {
    const page = await visit(CODE);
    type(retail(), "70");
    page.unmount();
    hook.loadSharedRecipe.mockResolvedValue({
      status: "found",
      recipe: { ...THEIRS.recipe, retailPrice: 99 },
    });
    await visit(CODE);
    expect(retail()).toHaveValue("70");
    await click("Open the shared recipe");
    expect(retail()).toHaveValue("99");
    await click("Bring them back");
    expect(retail()).toHaveValue("70");
  });

  it("says next to the changes that it is no longer shared", async () => {
    const page = await visit(CODE);
    type(retail(), "70");
    page.unmount();
    hook.loadSharedRecipe.mockResolvedValue({ status: "missing" });
    await visit(CODE);
    expect(retail()).toHaveValue("70");
    expect(screen.getByText(/invalid or is no longer shared/)).toBeInTheDocument();
  });

  it("does not come back over a recipe that was saved before it arrived", async () => {
    let resolve!: (answer: unknown) => void;
    hook.loadSharedRecipe.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    hook.saveRecipe.mockResolvedValue({ ok: true, recipe: { ...SAVED, id: 9, name: "Quick" } });
    await visit(CODE);
    build("Quick");
    await click("Save");
    await act(async () => resolve(THEIRS));
    expect(name()).toHaveValue("Quick");
    expect(screen.queryByText(/shared recipe/)).toBeNull();
  });
});

describe("the share link of kept changes", () => {
  const SHARED = { ...SAVED, shareCode: "d".repeat(32), isPublic: true };
  afterEach(() => Object.assign(hook, { savedRecipes: [SAVED], recipesLoading: false }));
  const changeShared = async () => {
    hook.savedRecipes = [SHARED];
    const page = await visit();
    fireEvent.click(screen.getByText(/Show saved recipes/));
    await click(/^Saved box/);
    type(retail(), "80");
    return page;
  };

  it("is not offered after sharing was stopped on another device", async () => {
    (await changeShared()).unmount();
    hook.savedRecipes = [SAVED];
    await visit();
    expect(retail()).toHaveValue("80");
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
    expect(screen.queryByText(/Your share link shows/)).toBeNull();
    expect(screen.getByRole("button", { name: "Make shareable" })).toBeInTheDocument();
  });

  it("is not offered after sharing was stopped here meanwhile", async () => {
    const page = await changeShared();
    await click("New");
    hook.savedRecipes = [SAVED];
    page.rerender(<BoxCalculator />);
    await click("Bring them back");
    expect(retail()).toHaveValue("80");
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
  });

  it("is not offered when the saved recipe is gone", async () => {
    (await changeShared()).unmount();
    hook.savedRecipes = [];
    await visit();
    expect(screen.queryByRole("button", { name: "Copy share link" })).toBeNull();
  });

  it("is the new one after it was shared again", async () => {
    (await changeShared()).unmount();
    hook.savedRecipes = [{ ...SHARED, shareCode: "f".repeat(32) }];
    const writeText = jest.fn();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await visit();
    await click("Copy share link");
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("f".repeat(32)));
  });
});

describe("an unsaved recipe waits for its owner", () => {
  it("when they sign out, here or in another tab", async () => {
    const page = await visit();
    build("Unsaved find");
    signedIn(null, true);
    page.rerender(<BoxCalculator />);
    await settle();
    expect(name()).toHaveValue(EMPTY);
    page.unmount();
    signedIn("u1");
    await visit();
    expect(name()).toHaveValue("Unsaved find");
  });

  it("when another account signs in while the page is open, and then theirs again", async () => {
    const page = await visit();
    build("Unsaved find");
    signedIn("u2");
    page.rerender(<BoxCalculator />);
    await settle();
    expect(name()).toHaveValue(EMPTY);
    expect(screen.queryByText(/Unsaved find/)).toBeNull();
    signedIn("u1");
    page.rerender(<BoxCalculator />);
    await settle();
    expect(name()).toHaveValue("Unsaved find");
  });
});

describe("signing in elsewhere while the calculator is open", () => {
  const signInElsewhere = async (page: ReturnType<typeof render>) => {
    signedIn("u1");
    page.rerender(<BoxCalculator />);
    await settle();
  };
  const buildAndSignOut = async () => {
    const page = await visit();
    build("Mine");
    signedIn(null, true);
    page.rerender(<BoxCalculator />);
    await settle();
    expect(screen.queryByText(/Mine/)).toBeNull();
    return page;
  };

  it("brings the recipe back after signing out here", async () => {
    const page = await buildAndSignOut();
    await signInElsewhere(page);
    expect(name()).toHaveValue("Mine");
    expect(screen.getByText(/We kept the recipe you were working on/)).toBeInTheDocument();
  });

  it("brings it back after a session that had expired", async () => {
    const first = await visit();
    build("Mine");
    first.unmount();
    signedIn(null);
    const page = await visit();
    expect(name()).toHaveValue(EMPTY);
    await signInElsewhere(page);
    expect(name()).toHaveValue("Mine");
  });

  it("offers it when the visitor has started another one", async () => {
    const page = await buildAndSignOut();
    build("Next");
    await signInElsewhere(page);
    expect(name()).toHaveValue("Next");
    await click("Mine");
    expect(name()).toHaveValue("Mine");
  });

  it("does not load a shared recipe again, and offers the changes made to it", async () => {
    const first = await visit(CODE);
    type(retail(), "70");
    first.unmount();
    signedIn(null);
    const page = await visit(CODE);
    expect(retail()).toHaveValue("150");
    hook.loadSharedRecipe.mockClear();
    await signInElsewhere(page);
    expect(retail()).toHaveValue("150");
    expect(hook.loadSharedRecipe).not.toHaveBeenCalled();
    await click("Theirs");
    expect(retail()).toHaveValue("70");
  });

  it("does not offer it to another account, after a session that ended by itself", async () => {
    const page = await visit();
    build("Mine");
    signedIn(null);
    page.rerender(<BoxCalculator />);
    await settle();
    await click("New");
    type(retail(), "5");
    expect(screen.getByRole("button", { name: "Mine" })).toBeInTheDocument();
    signedIn("u2");
    page.rerender(<BoxCalculator />);
    await settle();
    expect(screen.queryByText(/Mine/)).toBeNull();
    expect(retail()).toHaveValue("5");
  });

  it("does not undo New", async () => {
    signedIn(null);
    const page = await visit();
    build("Put aside");
    await click("New");
    await signInElsewhere(page);
    expect(name()).toHaveValue(EMPTY);
    await click("Bring them back");
    expect(name()).toHaveValue("Put aside");
  });
});

it("does not count US dollars as Canadian ones", async () => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
  await settle();
  build("Pasted price");
  type(retail(), "US$50.00");
  expect(screen.getByRole("alert")).toHaveTextContent(/This field is in CAD/);
  expect(screen.queryByText("C$50.00")).toBeNull();
  await click("Save");
  expect(hook.saveRecipe).not.toHaveBeenCalled();
  // The other currency, as the message says.
  await click(/USD/);
  expect(retail()).toHaveValue("US$50.00");
  expect(screen.queryByRole("alert")).toBeNull();
  hook.saveRecipe.mockResolvedValue(failed);
  await click("Save");
  expect(hook.saveRecipe.mock.calls[0][0]).toMatchObject({ retailPrice: 50, currency: "USD" });
});

it.each([
  [/^Promo/, "US$20", "Correct the promo value to see the result."],
  [/^Retail/, "abc", "Correct the retail price to see the result."],
])("gives no verdict while %p holds %p", async (field, text, hint) => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
  await settle();
  build("Refused amount");
  type(screen.getByLabelText(/^Promo/), "4");
  type(retail(), "20");
  expect(screen.getByText("Overpriced")).toBeInTheDocument();
  type(screen.getByLabelText(field), text);
  expect(screen.queryByText(/^(Good Deal|Fair Price|Overpriced)$/)).toBeNull();
  expect(screen.getByText(hint)).toBeInTheDocument();
  expect(screen.queryByText(/Enter the retail price to see/)).toBeNull();
  type(screen.getByLabelText(field), "20");
  expect(screen.getByText(/^(Good Deal|Fair Price|Overpriced)$/)).toBeInTheDocument();
  expect(screen.queryByText(hint)).toBeNull();
});

it("does not save an amount that it cannot convert, and says why", async () => {
  // Typed in two currencies, and no exchange rate (none in these tests, which show USD).
  const page = await visit();
  build("Two currencies");
  type(retail(), "50");
  type(screen.getByLabelText(/^Promo/), "5");
  page.unmount();
  for (const key of Object.keys(window.localStorage).filter((k) => k.startsWith("pokefin.boxDraft"))) {
    const draft = JSON.parse(window.localStorage.getItem(key) as string);
    draft.form.retail.currency = "CAD";
    window.localStorage.setItem(key, JSON.stringify(draft));
  }
  await visit();
  expect(screen.getByText(/we cannot convert the retail price of C\$50\.00/)).toBeInTheDocument();
  expect(screen.queryByText(/Enter the retail price to see/)).toBeNull();
  // A verdict without the retail price or the promo value would be wrong.
  expect(screen.queryByText(/^(Good Deal|Fair Price|Overpriced)$/)).toBeNull();
  await click("Save");
  expect(screen.getByRole("alert")).toHaveTextContent(/could not get the exchange rate/);
  expect(hook.saveRecipe).not.toHaveBeenCalled();
});

describe("the same recipe, changed on another device (boxbuyer-2)", () => {
  const V1: BoxRecipe = { ...SAVED, updatedAt: "2026-09-01T00:00:00Z" };
  const V2: BoxRecipe = { ...V1, retailPrice: 99, updatedAt: "2026-09-01T00:01:00Z" };
  const changed = (current: BoxRecipe) => ({ ok: false, reason: "changed", message: "It was changed elsewhere.", current });
  const question = () => screen.queryByText(/was changed in another tab or on another device/);
  const openSaved = async () => {
    fireEvent.click(screen.getByText(/Show saved recipes/));
    await click(/^Saved box/);
  };
  beforeEach(() => Object.assign(hook, { savedRecipes: [V1] }));
  afterEach(() => Object.assign(hook, { savedRecipes: [SAVED] }));

  it("saves on top of it without a question when it changed something else", async () => {
    await visit();
    await openSaved();
    type(name(), "Renamed");
    hook.saveRecipe
      .mockResolvedValueOnce(changed(V2))
      .mockResolvedValueOnce({ ok: true, recipe: { ...V2, name: "Renamed", updatedAt: "2026-09-01T00:02:00Z" } });
    await click("Update");
    const [first, second] = hook.saveRecipe.mock.calls;
    expect(first).toMatchObject([{ updatedAt: V1.updatedAt }, expect.any(String), ["name"], null]);
    expect(second).toMatchObject([{ updatedAt: V2.updatedAt, retailPrice: 99 }, expect.any(String), ["name"], null]);
    expect(retail()).toHaveValue("99");
    expect(screen.getByRole("button", { name: "Saved!" })).toBeInTheDocument();
    expect(question()).toBeNull();
  });

  it.each(["stays", "leaves the page"])("asks when the visitor typed over its news before the answer, and %s", async (then) => {
    const merged = { ...V2, name: "Renamed", updatedAt: "2026-09-01T00:02:00Z" };
    const page = await visit();
    await openSaved();
    type(name(), "Renamed");
    hook.saveRecipe.mockResolvedValueOnce(changed(V2));
    const answer = pendingSave();
    await click("Update");
    type(retail(), "80");
    if (then === "leaves the page") page.unmount();
    hook.savedRecipes = [merged];
    await answer({ ok: true, recipe: merged });
    if (then === "leaves the page") await visit();
    expect(retail()).toHaveValue("80");
    expect(question()).toHaveTextContent("The newer version has different prices.");
    hook.saveRecipe.mockResolvedValueOnce({ ok: true, recipe: { ...merged, retailPrice: 80, updatedAt: "2026-09-01T00:03:00Z" } });
    await click("Save mine anyway");
    expect(hook.saveRecipe.mock.calls[2]).toMatchObject([
      { updatedAt: merged.updatedAt, retailPrice: 80 }, expect.any(String), ["amounts"], null,
    ]);
    expect(question()).toBeNull();
  });

  it("gives up after a few tries when it keeps changing", async () => {
    await visit();
    await openSaved();
    type(name(), "Renamed");
    hook.saveRecipe.mockResolvedValue(changed(V2));
    await click("Update");
    expect(hook.saveRecipe).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't save this recipe/);
  });

  it("asks also when the list could not be loaded, and keeps asking while the visitor types", async () => {
    await visit();
    await openSaved();
    hook.savedRecipes = [];
    type(retail(), "80");
    hook.saveRecipe.mockResolvedValueOnce(changed(V2));
    await click("Update");
    expect(question()).toHaveTextContent("The newer version has different prices.");
    type(retail(), "81");
    expect(question()).toBeInTheDocument();
    hook.saveRecipe.mockResolvedValueOnce({ ok: true, recipe: { ...V2, retailPrice: 81, updatedAt: "2026-09-01T00:02:00Z" } });
    await click("Save mine anyway");
    expect(hook.saveRecipe.mock.calls[1]).toMatchObject([
      { id: 3, updatedAt: V2.updatedAt, retailPrice: 81 }, expect.any(String), ["amounts"], null,
    ]);
    expect(question()).toBeNull();
  });

  it("asks about what came with the newer version when the answer to Save mine anyway is lost", async () => {
    const other = { ...V2, packs: [{ id: "p9", setId: 7, quantity: 9 }] };
    await visit();
    await openSaved();
    type(retail(), "80");
    hook.saveRecipe.mockResolvedValueOnce(changed(other));
    await click("Update");
    hook.saveRecipe.mockResolvedValueOnce(failed);
    await click("Save mine anyway");
    // Changed from 2 packs. The visitor has never seen the 9.
    await click("Increase Surging Sparks quantity");
    hook.saveRecipe.mockResolvedValueOnce(
      changed({ ...other, retailPrice: 80, updatedAt: "2026-09-01T00:02:00Z" })
    );
    await click("Update");
    expect(question()).toHaveTextContent("The newer version has different packs.");
  });

  it("does not ask about a save of its own whose answer was lost", async () => {
    await visit();
    await openSaved();
    type(retail(), "99");
    hook.saveRecipe.mockResolvedValueOnce(failed);
    await click("Update");
    type(retail(), "80");
    hook.saveRecipe
      .mockResolvedValueOnce(changed(V2))
      .mockResolvedValueOnce({ ok: true, recipe: { ...V2, retailPrice: 80, updatedAt: "2026-09-01T00:02:00Z" } });
    await click("Update");
    expect(question()).toBeNull();
    expect(screen.getByRole("button", { name: "Saved!" })).toBeInTheDocument();
  });

  it("asks when a new recipe had been saved after all, and was changed since", async () => {
    await visit();
    build("Lost answer");
    hook.saveRecipe.mockResolvedValueOnce(failed);
    await click("Save");
    hook.saveRecipe.mockResolvedValueOnce(changed({ ...V2, id: 9, name: "Lost answer" }));
    await click("Save");
    expect(question()).toHaveTextContent("The newer version has different packs.");
    await click("Open the newer version");
    expect(retail()).toHaveValue("99");
    expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bring them back" })).toBeInTheDocument();
  });

  it("asks as soon as a kept change comes back, and not before the list is there", async () => {
    const page = await visit();
    await openSaved();
    type(retail(), "80");
    page.unmount();
    hook.savedRecipes = [];
    const back = await visit();
    expect(retail()).toHaveValue("80");
    expect(question()).toBeNull();
    hook.savedRecipes = [V2];
    back.rerender(<BoxCalculator />);
    expect(question()).toBeInTheDocument();
    expect(screen.queryByText(/Click Update to keep it/)).toBeNull();
  });

  it("says so by name when the visitor has gone on to another recipe", async () => {
    await visit();
    await openSaved();
    type(retail(), "80");
    const answer = pendingSave();
    await click("Update");
    await click("New");
    hook.savedRecipes = [V2];
    await answer(changed(V2));
    expect(screen.getByRole("alert")).toHaveTextContent(/Open it to choose which version to keep/);
    fireEvent.click(screen.getAllByRole("button", { name: "Saved box" })[0]);
    await settle();
    expect(question()).toBeInTheDocument();
    expect(retail()).toHaveValue("80");
  });
});

describe("the visitor's own share link (boxbuyer-4)", () => {
  const OWN: BoxRecipe = {
    ...SAVED, name: "Theirs", shareCode: CODE, isPublic: true, updatedAt: "2026-09-01T00:00:00Z",
  };
  afterEach(() => Object.assign(hook, { savedRecipes: [SAVED] }));
  const isOwn = () => screen.queryByRole("button", { name: "Update" }) !== null;

  it.each(["before", "after"])("opens the saved recipe when the list comes %s it", async (when) => {
    if (when === "before") hook.savedRecipes = [OWN];
    const page = await visit(CODE);
    if (when === "after") {
      expect(isOwn()).toBe(false);
      // Work on it meanwhile is work on that recipe.
      type(retail(), "80");
      hook.savedRecipes = [OWN];
      page.rerender(<BoxCalculator />);
      expect(retail()).toHaveValue("80");
    }
    expect(isOwn()).toBe(true);
    expect(screen.getByRole("button", { name: "Copy share link" })).toBeInTheDocument();
    hook.saveRecipe.mockResolvedValueOnce({ ok: true, recipe: { ...OWN, updatedAt: "2026-09-01T00:01:00Z" } });
    await click("Update");
    expect(hook.saveRecipe.mock.calls[0][0]).toMatchObject({ id: 3, updatedAt: OWN.updatedAt });
  });

  it("does not replace what was typed before the shared recipe came, and offers the saved one", async () => {
    hook.savedRecipes = [OWN];
    let resolve!: (answer: unknown) => void;
    hook.loadSharedRecipe.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    await visit(CODE);
    build("Something else");
    await act(async () => resolve(THEIRS));
    expect(name()).toHaveValue("Something else");
    expect(isOwn()).toBe(false);
    await click("Open the shared recipe");
    expect(name()).toHaveValue("Theirs");
    expect(isOwn()).toBe(true);
  });

  it.each([
    ["is still loading", { recipesLoading: true }],
    ["could not be loaded", { recipesError: true }],
    ["does not go that far", { remainingRecipes: 1 }],
  ])("saves into the saved recipe when the list %s", async (_, list) => {
    Object.assign(hook, list, { savedRecipes: [] });
    await visit(CODE);
    type(retail(), "80");
    hook.saveRecipe
      .mockResolvedValueOnce({ ok: false, reason: "changed", message: "It was changed elsewhere.", current: OWN })
      .mockResolvedValueOnce({ ok: true, recipe: { ...OWN, retailPrice: 80, updatedAt: "2026-09-01T00:01:00Z" } });
    await click("Save");
    const [asked, saved] = hook.saveRecipe.mock.calls;
    // Whose recipe it is, only the server knows.
    expect(asked[0].id).toBeUndefined();
    expect(asked[3]).toBe(CODE);
    expect(saved).toMatchObject([{ id: 3, updatedAt: OWN.updatedAt, retailPrice: 80 }, expect.any(String), ["amounts"], null]);
    expect(screen.getByRole("button", { name: "Saved!" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy share link" })).toBeInTheDocument();
    Object.assign(hook, { recipesLoading: false, recipesError: false, remainingRecipes: 0 });
  });

  it("offers nothing after a reload in the middle of the work, also before the list is there", async () => {
    hook.savedRecipes = [OWN];
    const page = await visit(CODE);
    type(retail(), "80");
    page.unmount();
    Object.assign(hook, { savedRecipes: [], recipesLoading: true });
    const reloaded = await visit(CODE);
    expect(retail()).toHaveValue("80");
    expect(screen.queryByText(/is ready/)).toBeNull();
    Object.assign(hook, { savedRecipes: [OWN], recipesLoading: false });
    reloaded.rerender(<BoxCalculator />);
    expect(screen.queryByText(/is ready/)).toBeNull();
    expect(isOwn()).toBe(true);
  });

  it("is still the saved one when the changes are found on the plain page", async () => {
    hook.savedRecipes = [];
    const page = await visit(CODE);
    type(retail(), "80");
    page.unmount();
    hook.savedRecipes = [OWN];
    await visit();
    expect(retail()).toHaveValue("80");
    expect(isOwn()).toBe(true);
  });

  it("does not name the link for a recipe that did not start from it", async () => {
    hook.loadSharedRecipe.mockResolvedValue({ status: "failed" });
    await visit(CODE);
    build("Something else");
    hook.saveRecipe.mockResolvedValue(failed);
    await click("Save");
    expect(hook.saveRecipe.mock.calls[0][3]).toBeNull();
  });

  it("does not take a friend's recipe that waited for it", async () => {
    // Saved at the friend's link, and gone on to the own one before the answer.
    const FRIENDS = "f".repeat(32);
    hook.savedRecipes = [OWN];
    hook.loadSharedRecipe.mockResolvedValueOnce({ status: "found", recipe: { ...THEIRS.recipe, name: "Friend's", retailPrice: 60 } });
    const page = await visit(FRIENDS);
    const answer = pendingSave();
    await click("Save");
    goTo(CODE);
    page.rerender(<BoxCalculator />);
    await settle();
    await answer(failed);
    expect(isOwn()).toBe(true);
    await click("Friend's");
    expect(name()).toHaveValue("Friend's");
    expect(retail()).toHaveValue("60");
    expect(isOwn()).toBe(false);
    hook.saveRecipe.mockResolvedValue(failed);
    await click("Save");
    expect(hook.saveRecipe.mock.calls[1]).toMatchObject([{ name: "Friend's" }, hook.saveRecipe.mock.calls[0][1], expect.anything(), null]);
  });

  it("leaves a friend's link a copy", async () => {
    hook.savedRecipes = [{ ...OWN, shareCode: "f".repeat(32) }];
    await visit(CODE);
    expect(name()).toHaveValue("Theirs");
    expect(isOwn()).toBe(false);
  });
});

describe("Back brings the page from the browser's memory (monday-4)", () => {
  const PREFIX = "pokefin.boxDraft.";
  const show = async (type: "pagehide" | "pageshow") => {
    act(() => void window.dispatchEvent(Object.assign(new Event(type), { persisted: true })));
    await settle();
  };
  const stored = () => Object.keys(window.localStorage).filter((key) => key.startsWith(PREFIX));
  /** What the other tab did with the recipe while this page was away. */
  const elsewhere = (change: (raw: string) => string | null) => {
    const [key] = stored();
    const next = change(window.localStorage.getItem(key)!);
    if (next === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, next);
  };
  /** The other tab has the lock of this recipe. */
  const openInOtherTab = (id: string | null) =>
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: id === null ? undefined : {
        request,
        query: async () => ({ held: [{ name: PREFIX + id, clientId: "another tab" }] }),
      },
    });
  afterEach(() => openInOtherTab(null));

  it("goes on with the newer version that another tab left", async () => {
    await visit();
    build("Christmas box");
    await show("pagehide");
    elsewhere((raw) => raw.replace("Christmas box", "Newer box"));
    await show("pageshow");
    expect(name()).toHaveValue("Newer box");
    expect(screen.getByText(/We kept the recipe you were working on/)).toBeInTheDocument();
    addPack();
    expect(stored()).toHaveLength(1);
    expect(window.localStorage.getItem(stored()[0])).toContain("Newer box");
  });

  it("says so when it is open in another tab, and leaves it alone", async () => {
    await visit();
    build("Christmas box");
    await show("pagehide");
    openInOtherTab(stored()[0].slice(PREFIX.length));
    elsewhere((raw) => raw.replace("Christmas box", "Newer box"));
    await show("pageshow");
    expect(name()).toHaveValue(EMPTY);
    expect(screen.getByText(/Your recipe “Christmas box” is open in another tab/)).toBeInTheDocument();
    build("Another");
    expect(stored().map((key) => /Newer box|Another/.exec(window.localStorage.getItem(key)!)?.[0]).sort()).toEqual(["Another", "Newer box"]);
  });

  it("does not bring back a recipe that was saved or discarded there", async () => {
    await visit();
    build("Christmas box");
    await show("pagehide");
    elsewhere(() => null);
    await show("pageshow");
    expect(name()).toHaveValue(EMPTY);
    expect(screen.getByText(/“Christmas box” .* was saved or removed there/)).toBeInTheDocument();
    expect(stored()).toEqual([]);
  });

  it("changes nothing when nobody touched it", async () => {
    await visit();
    build("Christmas box");
    await show("pagehide");
    await show("pageshow");
    expect(name()).toHaveValue("Christmas box");
    expect(screen.queryByText(/We kept the recipe/)).toBeNull();
    type(name(), "Christmas box 2");
    expect(window.localStorage.getItem(stored()[0])).toContain("Christmas box 2");
  });

  it("keeps the recipe on the page when the browser stores nothing", async () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await visit();
    build("Christmas box");
    await show("pagehide");
    await show("pageshow");
    expect(name()).toHaveValue("Christmas box");
  });
});
