// What becomes of a recipe that is not saved yet: every way to leave it, and
// every way to find it again.
import { act, fireEvent, render, screen } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";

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

  it("stays too when nothing was changed", async () => {
    signedIn(null);
    const page = await visit(CODE);
    fireEvent.click(screen.getByRole("link", { name: "Sign up" }));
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
