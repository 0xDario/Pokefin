// What becomes of a recipe that is not saved yet: every way to leave it, and
// every way to find it again.
import { act, fireEvent, render, screen } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";
import { currencyWrapper } from "../../../lib/testing/currency";

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useSearchParams: () => mockSearch }));

const auth: { user: { id: string } | null; sessionStatus: string; signedOutHere: boolean; loading: boolean } = {
  user: null,
  sessionStatus: "unknown",
  signedOutHere: false,
  loading: false,
};
const signedIn = (id: string | null, here = false) => {
  auth.user = id === null ? null : { id };
  auth.sessionStatus = id === null ? "anonymous" : "authenticated";
  auth.signedOutHere = here;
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

  it.each(["Sign up", "Sign in to save", "Sign Up in the header"])("stays too when nothing was changed, after %s", async (label) => {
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
  });
});

describe("an unsaved recipe waits for its owner", () => {
  it("when they sign out here", async () => {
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
