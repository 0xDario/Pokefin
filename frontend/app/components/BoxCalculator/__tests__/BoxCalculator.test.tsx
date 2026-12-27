import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";
import { useCurrency } from "../../../context/CurrencyContext";
import { currencyWrapper } from "../../../lib/testing/currency";

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearch,
}));

const auth: {
  user: { id: string } | null;
  sessionStatus: string;
  loading: boolean;
} = { user: null, sessionStatus: "unknown", loading: false };
const signedIn = (id: string | null) => {
  auth.user = id === null ? null : { id };
  auth.sessionStatus = id === null ? "anonymous" : "authenticated";
};
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => auth }));

const SETS = [{ id: 7, name: "Surging Sparks", code: "SSP", releaseDate: "2024-11-08" }];
const getPackPrice = () => 5;
jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn(() => Promise.resolve(null)),
}));
const prices = {
  sets: SETS,
  untracked: [{ id: 90, name: "Hidden Fates" }],
  loading: false,
  error: false,
  reload: jest.fn(),
  getPackPrice: getPackPrice as (setId: number) => number | null,
};
jest.mock("../hooks/useBoosterBoxPrices", () => ({ useBoosterPackPrices: () => prices }));

const SAVED: BoxRecipe = {
  id: 3,
  name: "Saved CAD box",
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
jest.mock("../hooks/useBoxRecipes", () => ({
  useBoxRecipes: () => hook,
}));
const done = (recipe: BoxRecipe) => ({ ok: true, recipe });
const failure = (reason = "failed", message = "It did not work.") => ({ ok: false, reason, message });
const found = (recipe: Partial<BoxRecipe>) => ({
  status: "found",
  recipe: { ...SAVED, id: undefined, shareCode: undefined, ...recipe },
});

const writeText = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  signedIn("u1");
  Object.assign(prices, { sets: SETS, loading: false, error: false, getPackPrice });
  mockSearch = new URLSearchParams();
  Object.assign(hook, { savedRecipes: [SAVED], remainingRecipes: 0 });
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

function openSavedAndLoad() {
  fireEvent.click(screen.getByText(/Show saved recipes/));
  fireEvent.click(screen.getByText("Saved CAD box"));
}

it("labels a saved recipe's price in its own currency without converting (F059)", async () => {
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  // Display currency defaults to CAD; C$150 must not become C$204.00.
  expect(screen.getByText(/C\$150\.00/)).toBeInTheDocument();
  expect(screen.queryByText(/C\$204\.00/)).not.toBeInTheDocument();
});

it("switches the display currency to the loaded recipe's currency (F059)", () => {
  hook.savedRecipes = [{ ...SAVED, currency: "USD", name: "Saved CAD box" }];
  render(<BoxCalculator />);
  openSavedAndLoad();
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
});

const retail = () => screen.getByLabelText(/^Retail/) as HTMLInputElement;
const promo = () => screen.getByLabelText(/^Promo/) as HTMLInputElement;
const choose = (name: RegExp) =>
  fireEvent.click(
    within(screen.getByRole("group", { name: "Currency" })).getByRole("button", { name })
  );

it("converts the typed amounts when the currency changes, and keeps the verdict", () => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
  openSavedAndLoad();
  fireEvent.change(promo(), { target: { value: "15" } });
  const verdict = () => screen.getByText(/^(Good Deal|Fair Price|Overpriced)$/).textContent;
  const before = verdict();
  choose(/USD/);
  expect(retail()).toHaveValue("100");
  expect(promo()).toHaveValue("10");
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
  expect(verdict()).toBe(before);
  choose(/CAD/);
  expect(retail()).toHaveValue("150");
  expect(promo()).toHaveValue("15");
});

describe("the figures on the page add up", () => {
  const show = (usd: number, rate: number, quantity: string, price: string) => {
    Object.assign(prices, { getPackPrice: () => usd });
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", rate) });
    add(quantity);
    type(retail(), price);
    const row = within(screen.getByRole("table")).getByText("Surging Sparks").closest("tr")!;
    return Array.from(row.cells).map((cell) => cell.textContent);
  };

  it.each([
    // [US$ a pack, rate, quantity, per pack, value]
    [2.92, 1.375, "1", "C$4.02", "C$4.02"],
    [9.02, 1.4377, "36", "C$12.97", "C$466.92"],
    [8.54, 1.4377, "5", "C$12.28", "C$61.40"],
  ])("US$%p at %p, %s packs", (usd, rate, quantity, perPack, value) => {
    expect(show(usd, rate, quantity, "50")).toEqual(["Surging Sparks", perPack, quantity, value]);
    // The row in the pack list, the breakdown, "Pack Value", "NAV" and "Total NAV".
    expect(screen.getByText(`${perPack}/pack`)).toBeInTheDocument();
    const list = screen.getByRole("button", { name: "Remove Surging Sparks" }).parentElement!;
    expect(list).toHaveTextContent(value);
    expect(screen.getAllByText(value).length).toBeGreaterThanOrEqual(5);
  });

  it("and the same amount is at NAV", () => {
    show(5.68, 1.4377, "1", "8.17");
    expect(screen.getByText("At NAV")).toBeInTheDocument();
    const row = screen.getByText("Difference").closest("tr")!;
    expect(row).toHaveTextContent("C$0.00 (0.0%)");
  });
});

it.each([39.99, 100, 149.99, 199.99])("gives back the typed %p after a look in USD", (typed) => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.4377) });
  fireEvent.change(retail(), { target: { value: String(typed) } });
  choose(/USD/);
  expect(Number(retail().value)).toBe(Math.round((typed / 1.4377) * 100) / 100);
  choose(/CAD/);
  expect(retail()).toHaveValue(String(typed));
});

it("saves the price as typed after a look in USD, and keeps an edit made there", async () => {
  hook.savedRecipes = [{ ...SAVED, retailPrice: 149.99, promoValue: 5 }];
  hook.saveRecipe.mockResolvedValue(done(SAVED));
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.4377) });
  openSavedAndLoad();
  choose(/USD/);
  expect(retail()).toHaveValue("104.33");
  fireEvent.change(promo(), { target: { value: "10" } });
  // The edit does not turn the other amount into a converted one.
  choose(/CAD/);
  expect(promo()).toHaveValue("14.38");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
  });
  expect(hook.saveRecipe.mock.calls[0][0]).toMatchObject({
    retailPrice: 149.99,
    promoValue: 14.38,
    currency: "CAD",
  });
});

it("follows the site currency, but not under amounts that are already typed", () => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("USD", 1.5) });
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
  openSavedAndLoad();
  expect(retail()).toHaveValue("150");
  expect(screen.getByText("Retail / Sticker Price (CAD)")).toBeInTheDocument();
  // Loading a recipe does not change the visitor's preference.
  expect(window.localStorage.getItem("pokefin.currency")).toBe("USD");
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
});

it("values nothing in CAD without an exchange rate, and never relabels the amounts", async () => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", null) });
  await act(async () => {});
  openSavedAndLoad();
  expect(screen.getByRole("status")).toHaveTextContent(/amounts below are in CAD/);
  expect(screen.getByText("--/pack")).toBeInTheDocument();
  choose(/USD/);
  expect(retail()).toHaveValue("150");
  expect(screen.getByText("Retail / Sticker Price (CAD)")).toBeInTheDocument();
});

it("saves with the display currency and without isPublic (F055, F059)", async () => {
  hook.saveRecipe.mockResolvedValue(done({ ...SAVED, shareCode: null }));
  render(<BoxCalculator />);
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
  });
  const sent = hook.saveRecipe.mock.calls[0][0];
  expect(sent).toMatchObject({ id: 3, currency: "CAD" });
  expect(sent).not.toHaveProperty("isPublic");
  expect(sent).not.toHaveProperty("shareCode");
});

it("offers Make shareable for a saved recipe and then the copy link (F055)", async () => {
  hook.setRecipeSharing.mockImplementation(async () => {
    // The hook also puts the answer in the list.
    hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
    return done(hook.savedRecipes[0]);
  });
  render(<BoxCalculator />);
  expect(screen.queryByRole("button", { name: "Make shareable" })).not.toBeInTheDocument();
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Make shareable" }));
  });
  expect(hook.setRecipeSharing).toHaveBeenCalledWith(3, true);
  expect(screen.getByRole("button", { name: "Copy share link" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Stop sharing" })).toBeInTheDocument();
});

it("shows Copied! only after the clipboard write resolves (F116)", async () => {
  hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
  writeText.mockResolvedValue(undefined);
  render(<BoxCalculator />);
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
  });
  expect(writeText).toHaveBeenCalledWith(`http://localhost:3000/box-calculator?recipe=${"d".repeat(32)}`);
  expect(screen.getByRole("button", { name: "Copied!" })).toBeInTheDocument();
});

it("reports a rejected clipboard write and shows the link to copy by hand (F116)", async () => {
  hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
  writeText.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
  render(<BoxCalculator />);
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy share link" }));
  });
  expect(screen.queryByText("Copied!")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/Copy the link manually/)).toHaveValue(
    `http://localhost:3000/box-calculator?recipe=${"d".repeat(32)}`
  );
});

it("ignores a shared-recipe answer for a link that is no longer current (F116, cancel flag)", async () => {
  mockSearch = new URLSearchParams(`recipe=${"e".repeat(32)}`);
  const pending: Array<(answer: unknown) => void> = [];
  hook.loadSharedRecipe.mockImplementation(
    () => new Promise<unknown>((resolve) => { pending.push(resolve); })
  );
  const { rerender } = render(<BoxCalculator />);
  expect(hook.loadSharedRecipe).toHaveBeenCalledTimes(1);

  // The ?recipe= value changes before the first answer arrives.
  mockSearch = new URLSearchParams(`recipe=${"f".repeat(32)}`);
  rerender(<BoxCalculator />);
  expect(hook.loadSharedRecipe).toHaveBeenCalledTimes(2);

  await act(async () => {
    pending[0](found({ name: "Stale" }));
  });
  // Without the cancelled flag this would read "Stale".
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("My Collection Box");

  await act(async () => {
    pending[1](found({ name: "Current" }));
  });
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Current");
});

it("does not overwrite a recipe the visitor started before the shared one arrived (F116)", async () => {
  mockSearch = new URLSearchParams(`recipe=${"e".repeat(32)}`);
  let resolveShared: (answer: unknown) => void = () => {};
  hook.loadSharedRecipe.mockImplementation(
    () => new Promise<unknown>((resolve) => { resolveShared = resolve; })
  );
  render(<BoxCalculator />);
  openSavedAndLoad(); // the form now holds 1 pack
  await act(async () => {
    resolveShared(found({ name: "Late" }));
  });
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Saved CAD box");
});

it("says so when a shared link does not resolve", async () => {
  mockSearch = new URLSearchParams(`recipe=${"e".repeat(32)}`);
  hook.loadSharedRecipe.mockResolvedValue({ status: "missing" });
  render(<BoxCalculator />);
  await waitFor(() =>
    expect(screen.getByText(/invalid or is no longer shared/)).toBeInTheDocument()
  );
});

describe("an answer that arrives after the form moved on", () => {
  /** Load the saved recipe, start `action`, click New, then let it answer. */
  async function answerAfterNew(request: jest.Mock, buttonName: string, answer: BoxRecipe) {
    let resolve!: (answer: unknown) => void;
    request.mockReturnValue(new Promise<unknown>((r) => { resolve = r; }));
    render(<BoxCalculator />);
    openSavedAndLoad();
    fireEvent.click(screen.getByRole("button", { name: buttonName }));
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    await act(async () => resolve(done(answer)));
  }

  it("does not put another recipe's share link on the new form", async () => {
    await answerAfterNew(hook.setRecipeSharing, "Make shareable", { ...SAVED, shareCode: "a".repeat(32), isPublic: true });
    expect(screen.queryByRole("button", { name: "Copy share link" })).not.toBeInTheDocument();
  });

  it("does not make the new form overwrite the recipe that was being saved", async () => {
    await answerAfterNew(hook.saveRecipe, "Update", SAVED);
    expect(screen.queryByRole("button", { name: "Make shareable" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update" })).not.toBeInTheDocument();
  });

  it("lets the new form be saved", async () => {
    await answerAfterNew(hook.saveRecipe, "Update", SAVED);
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("does not clear a recipe opened while another one was being deleted", async () => {
    let resolve!: (answer: unknown) => void;
    hook.deleteRecipe.mockReturnValue(new Promise<unknown>((r) => { resolve = r; }));
    hook.savedRecipes = [SAVED, { ...SAVED, id: 4, name: "Second box" }];
    render(<BoxCalculator />);
    openSavedAndLoad();
    fireEvent.click(screen.getAllByTitle("Delete recipe")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Delete recipe" }));
    fireEvent.click(screen.getByText("Second box"));
    await act(async () => resolve({ ok: true }));
    expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Second box");
  });
});

it("runs one save or sharing change at a time", async () => {
  // Overlapping answers for one recipe could replace a new share code with an old null.
  let resolve!: (answer: unknown) => void;
  hook.saveRecipe.mockReturnValue(new Promise<unknown>((r) => { resolve = r; }));
  hook.setRecipeSharing.mockReturnValue(new Promise<unknown>(() => {}));
  render(<BoxCalculator />);
  openSavedAndLoad();
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(screen.getByRole("button", { name: "Make shareable" })).toBeDisabled();
  await act(async () => resolve(done(SAVED)));
  fireEvent.click(screen.getByRole("button", { name: "Make shareable" }));
  expect(screen.getByRole("button", { name: "Saved!" })).toBeDisabled();
  // Reopening the recipe must not unlock Save while the change is running.
  fireEvent.click(screen.getByText("Saved CAD box"));
  expect(screen.getByRole("button", { name: "Update" })).toBeDisabled();
});

it("gives every field and icon button a name (F031)", () => {
  render(<BoxCalculator />);
  openSavedAndLoad();
  expect(screen.getByRole("textbox", { name: "Recipe name" })).toHaveValue("Saved CAD box");
  expect(screen.getByRole("combobox", { name: "Booster pack set" })).toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "Qty:" })).toHaveValue(1);
  expect(screen.getByLabelText("Promo / Extras Value (CAD)")).toHaveAccessibleDescription(/^Estimated value/);
  expect(screen.getByLabelText("Retail / Sticker Price (CAD)")).toHaveAccessibleDescription(/^The price/);
  expect(screen.getByRole("button", { name: "Delete recipe Saved CAD box" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove Surging Sparks" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Increase Surging Sparks quantity" }));
  fireEvent.click(screen.getByRole("button", { name: "Increase Surging Sparks quantity" }));
  fireEvent.click(screen.getByRole("button", { name: "Decrease Surging Sparks quantity" }));
  expect(screen.getByText("3", { selector: "span" })).toBeInTheDocument();
});

it("shows save validation inline instead of alert()", () => {
  const alertSpy = jest.spyOn(window, "alert").mockImplementation(() => {});
  render(<BoxCalculator />);
  openSavedAndLoad();
  fireEvent.change(screen.getByPlaceholderText(/Recipe name/), { target: { value: "   " } });
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(screen.getByText(/Give your recipe a name of 1 to/)).toBeInTheDocument();
  expect(hook.saveRecipe).not.toHaveBeenCalled();
  expect(alertSpy).not.toHaveBeenCalled();
});

it("keeps saying why a save failed until the visitor goes on, with the button ready", async () => {
  jest.useFakeTimers();
  try {
    hook.saveRecipe.mockResolvedValue(failure("failed", "We couldn't reach Pokéfin."));
    render(<BoxCalculator />);
    openSavedAndLoad();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update" }));
    });
    expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
    act(() => jest.advanceTimersByTime(60_000));
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't reach Pokéfin.");
    fireEvent.change(retail(), { target: { value: "140" } });
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it("gives the focus of Make shareable to the button that replaces it", async () => {
  const shared = { ...SAVED, shareCode: "d".repeat(32), isPublic: true };
  hook.setRecipeSharing.mockImplementation(async () => {
    hook.savedRecipes = [shared];
    return done(shared);
  });
  render(<BoxCalculator />);
  openSavedAndLoad();
  screen.getByRole("button", { name: "Make shareable" }).focus();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Make shareable" }));
  });
  expect(screen.getByRole("button", { name: "Copy share link" })).toHaveFocus();
});

it("asks in a dialog before it stops sharing", async () => {
  const confirmSpy = jest.spyOn(window, "confirm").mockImplementation(() => true);
  const shared = { ...SAVED, id: 4, name: "Shared box", shareCode: "d".repeat(32), isPublic: true };
  hook.savedRecipes = [shared];
  hook.setRecipeSharing.mockImplementation(async () => {
    // The hook also puts the answer in the list.
    hook.savedRecipes = [{ ...shared, shareCode: null, isPublic: false }];
    return done(hook.savedRecipes[0]);
  });
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  fireEvent.click(screen.getByText("Shared box"));
  fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
  const dialog = screen.getByRole("dialog", { name: "Stop sharing this recipe?" });
  expect(hook.setRecipeSharing).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop sharing" }));
  });
  expect(hook.setRecipeSharing).toHaveBeenCalledWith(4, false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Make shareable" })).toBeInTheDocument();
  expect(confirmSpy).not.toHaveBeenCalled();
});

it("keeps the stop-sharing dialog open while the change runs and when it fails", async () => {
  const shared = { ...SAVED, id: 4, name: "Shared box", shareCode: "d".repeat(32), isPublic: true };
  hook.savedRecipes = [shared];
  let resolve!: (answer: unknown) => void;
  hook.setRecipeSharing.mockReturnValue(new Promise<unknown>((r) => { resolve = r; }));
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  fireEvent.click(screen.getByText("Shared box"));
  fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
  const dialog = screen.getByRole("dialog", { name: "Stop sharing this recipe?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop sharing" }));
  expect(within(dialog).getByRole("button", { name: "Stopping…" })).toBeDisabled();
  await act(async () => resolve(failure("failed", "Could not update sharing. Please try again.")));
  // Once, in the dialog and not also on the page behind it.
  expect(screen.getAllByText("Could not update sharing. Please try again.")).toHaveLength(1);
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Could not update sharing.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Copy share link" })).toBeInTheDocument();
});

it("keeps sharing when the stop-sharing dialog is cancelled", () => {
  const shared = { ...SAVED, id: 4, name: "Shared box", shareCode: "d".repeat(32), isPublic: true };
  hook.savedRecipes = [shared];
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  fireEvent.click(screen.getByText("Shared box"));
  fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
  const dialog = screen.getByRole("dialog", { name: "Stop sharing this recipe?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(hook.setRecipeSharing).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Copy share link" })).toBeInTheDocument();
});

it("drops a save error when another recipe is opened", () => {
  render(<BoxCalculator />);
  openSavedAndLoad();
  fireEvent.change(screen.getByLabelText("Recipe name"), { target: { value: " " } });
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Give your recipe a name");
  fireEvent.click(screen.getByText("Saved CAD box"));
  expect(screen.queryByRole("alert")).toBeNull();
});

const add = (quantity?: string) => {
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "7" } });
  if (quantity !== undefined) {
    fireEvent.change(screen.getByLabelText("Qty:"), { target: { value: quantity } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Add Packs" }));
};
const name = () => screen.getByLabelText("Recipe name");
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe("the number fields", () => {
  it("lets the wheel scroll the page instead of changing the quantity (monday-5)", () => {
    render(<BoxCalculator />);
    const quantity = screen.getByLabelText("Qty:");
    quantity.focus();
    // A browser changes the number only in a field that has the focus.
    fireEvent.wheel(quantity);
    expect(quantity).not.toHaveFocus();
  });

  it("lets the quantity be emptied and typed again (box-2)", () => {
    render(<BoxCalculator />);
    const quantity = screen.getByLabelText("Qty:");
    type(quantity, "");
    expect(quantity).toHaveValue(null);
    type(quantity, "4");
    expect(quantity).toHaveValue(4);
    add();
    expect(screen.getByText("4", { selector: "span" })).toBeInTheDocument();
    // Left empty, it goes back to 1.
    type(quantity, "");
    fireEvent.blur(quantity);
    expect(quantity).toHaveValue(1);
  });

  it("keeps every character of a price as it is typed (box-16)", () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("USD", 1.5) });
    for (const text of ["0", "0.", "0.0", "0.05", ""]) {
      type(promo(), text);
      expect(promo()).toHaveValue(text);
    }
    type(promo(), "0.05");
    type(retail(), "45,99");
    add();
    expect(screen.getAllByText("US$0.05").length).toBeGreaterThan(0);
    expect(screen.getAllByText("US$45.99").length).toBeGreaterThan(0);
  });

  it("says so when a price is not a number, and does not save it", async () => {
    render(<BoxCalculator />);
    add();
    type(retail(), "forty");
    expect(retail()).toBeInvalid();
    expect(retail()).toHaveAccessibleDescription(/Enter an amount such as 45.99/);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText(/^Enter a retail price between 0 and 1,000,000/)).toBeInTheDocument();
    expect(hook.saveRecipe).not.toHaveBeenCalled();
  });

  it("refuses more packs of a set than can be saved, before the save (box-10)", () => {
    render(<BoxCalculator />);
    add("99999");
    add("2");
    expect(screen.getByRole("alert")).toHaveTextContent("up to 100,000 packs of one set");
    expect(screen.getByText("99999", { selector: "span" })).toBeInTheDocument();
  });

  it("asks for a set first", () => {
    render(<BoxCalculator />);
    fireEvent.click(screen.getByRole("button", { name: "Add Packs" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Select a set first.");
  });
});

it("follows a currency switch outside the calculator, and converts", () => {
  function Header() {
    const { setCurrency } = useCurrency();
    return <button onClick={() => setCurrency("USD")}>header USD</button>;
  }
  render(<><Header /><BoxCalculator /></>, { wrapper: currencyWrapper("CAD", 1.5) });
  type(retail(), "150");
  fireEvent.click(screen.getByText("header USD"));
  expect(retail()).toHaveValue("100");
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
});

it("saves the amounts in the currency they were typed in, whatever is shown (box-1)", async () => {
  hook.saveRecipe.mockResolvedValue(done(SAVED));
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.4377) });
  openSavedAndLoad();
  type(retail(), "45");
  choose(/USD/);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
  });
  expect(hook.saveRecipe.mock.calls[0][0]).toMatchObject({ retailPrice: 45, currency: "CAD" });
});

describe("unsaved changes (box-5)", () => {
  const shared = { ...SAVED, shareCode: "d".repeat(32), isPublic: true };

  it("says that the share link shows the last saved version, until it is saved", async () => {
    hook.savedRecipes = [shared];
    hook.saveRecipe.mockResolvedValue(done({ ...shared, retailPrice: 80 }));
    render(<BoxCalculator />);
    openSavedAndLoad();
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
    type(retail(), "80");
    expect(screen.getByText(/^Unsaved changes/)).toHaveTextContent(
      "Unsaved changes. Your share link shows the last saved version until you click Update."
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update" }));
    });
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
  });

  it("does not call a look in the other currency a change", () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
    openSavedAndLoad();
    choose(/USD/);
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
  });

  it("still counts what was typed while the save was running", async () => {
    let resolve!: (answer: unknown) => void;
    hook.saveRecipe.mockReturnValue(new Promise<unknown>((r) => { resolve = r; }));
    render(<BoxCalculator />);
    openSavedAndLoad();
    type(retail(), "80");
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    type(retail(), "85");
    await act(async () => resolve(done({ ...SAVED, retailPrice: 80 })));
    expect(retail()).toHaveValue("85");
    expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();
  });

  it("can bring back a recipe that made room for another one", () => {
    render(<BoxCalculator />);
    type(name(), "Not saved");
    add("3");
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    expect(name()).toHaveValue("My Collection Box");
    fireEvent.click(screen.getByRole("button", { name: "Bring them back" }));
    expect(name()).toHaveValue("Not saved");
    expect(screen.getByText("3", { selector: "span" })).toBeInTheDocument();
  });
});

describe("deleting a recipe", () => {
  const openDialog = () => {
    render(<BoxCalculator />);
    openSavedAndLoad();
    fireEvent.click(screen.getByTitle("Delete recipe"));
    return screen.getByRole("dialog", { name: "Delete this recipe?" });
  };

  it("asks first, and names the recipe and its link (box-4)", async () => {
    hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32) }];
    hook.deleteRecipe.mockResolvedValue({ ok: true });
    const dialog = openDialog();
    expect(dialog).toHaveAccessibleDescription(/Saved CAD box.*Its share link will stop working/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(hook.deleteRecipe).not.toHaveBeenCalled();
    expect(name()).toHaveValue("Saved CAD box");

    fireEvent.click(screen.getByTitle("Delete recipe"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete recipe" }));
    });
    expect(hook.deleteRecipe).toHaveBeenCalledWith(3);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(name()).toHaveValue("My Collection Box");
  });

  it("says in the dialog that it failed, and keeps the recipe (box-11)", async () => {
    hook.deleteRecipe.mockResolvedValue(failure("failed", "Could not delete this recipe. Please try again."));
    const dialog = openDialog();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete recipe" }));
    });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Could not delete this recipe.");
    expect(name()).toHaveValue("Saved CAD box");
  });
});

it("opens a saved recipe with a real button (box-12)", () => {
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  const row = screen.getByRole("button", { name: /^Saved CAD box/ });
  fireEvent.click(row);
  expect(name()).toHaveValue("Saved CAD box");
  expect(row).toHaveAttribute("aria-current", "true");
});

it("counts every recipe and offers the ones that are not listed yet (box-14)", () => {
  hook.remainingRecipes = 1204;
  render(<BoxCalculator />);
  fireEvent.click(screen.getByRole("button", { name: "Show saved recipes (1,205)" }));
  fireEvent.click(screen.getByRole("button", { name: "Load more (1,204 left)" }));
  expect(hook.loadMoreRecipes).toHaveBeenCalledTimes(1);
});

describe("a save that cannot work as it is (box-10)", () => {
  it("offers a recipe that was deleted elsewhere as a new one", async () => {
    hook.saveRecipe.mockResolvedValueOnce(failure("gone")).mockResolvedValueOnce(done({ ...SAVED, id: 9 }));
    render(<BoxCalculator />);
    openSavedAndLoad();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/was deleted.*click Save to keep it as a new recipe/);
    expect(name()).toHaveValue("Saved CAD box");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(hook.saveRecipe.mock.calls[1][0].id).toBeUndefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks to sign in again when the session has ended, and keeps the recipe", async () => {
    render(<BoxCalculator />);
    openSavedAndLoad();
    type(retail(), "80");
    hook.saveRecipe.mockImplementation(async () => {
      signedIn(null);
      return failure("signedOut");
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update" }));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/no longer signed in/);
    expect(screen.getByRole("link", { name: "Sign in to save" })).toHaveAttribute(
      "href",
      "/auth/login?next=%2Fbox-calculator"
    );
    expect(retail()).toHaveValue("80");
  });
});

it("sends one key with every attempt to save the same recipe (resilience-20)", async () => {
  hook.saveRecipe.mockResolvedValue(failure());
  render(<BoxCalculator />);
  add();
  for (let i = 0; i < 2; i += 1) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
  }
  const [first, second] = hook.saveRecipe.mock.calls.map((call) => call[1]);
  expect(first).toMatch(/^[0-9a-f-]{36}$/);
  expect(second).toBe(first);
});

describe("the recipe of a visitor who has to sign in first (box-6)", () => {
  const build = () => {
    type(name(), "My find");
    add("6");
    type(retail(), "45");
  };

  it("says that saving needs an account", () => {
    signedIn(null);
    render(<BoxCalculator />);
    expect(screen.getByText(/for free or sign in\. Your recipe stays in this browser for 30 days/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "sign up" })).toHaveAttribute(
      "href",
      "/auth/signup?next=%2Fbox-calculator"
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("is there after signing in, and can be saved", async () => {
    signedIn(null);
    const visit = render(<BoxCalculator />);
    build();
    visit.unmount();
    signedIn("u1");
    hook.saveRecipe.mockResolvedValue(done({ ...SAVED, name: "My find" }));
    render(<BoxCalculator />);
    expect(name()).toHaveValue("My find");
    expect(retail()).toHaveValue("45");
    expect(screen.getByText(/We kept the recipe you were working on/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(hook.saveRecipe.mock.calls[0][0]).toMatchObject({ name: "My find", retailPrice: 45 });
    // Saved, so there is nothing left to keep.
    expect(Object.keys(window.localStorage).filter((key) => key.startsWith("pokefin.boxDraft"))).toEqual([]);
  });

  it("is not shown to another account", () => {
    const visit = render(<BoxCalculator />);
    build();
    visit.unmount();
    signedIn("u2");
    const other = render(<BoxCalculator />);
    expect(name()).toHaveValue("My Collection Box");
    other.unmount();
    signedIn("u1");
    render(<BoxCalculator />);
    expect(name()).toHaveValue("My find");
  });

  it("belongs to the account that was signed in when it came back", () => {
    signedIn(null);
    const visit = render(<BoxCalculator />);
    build();
    visit.unmount();
    signedIn("u1");
    const back = render(<BoxCalculator />);
    type(name(), "My find, changed");
    back.unmount();
    signedIn("u2");
    render(<BoxCalculator />);
    expect(name()).toHaveValue("My Collection Box");
  });

  it("goes away when another account signs in while the page is open", () => {
    const { rerender } = render(<BoxCalculator />);
    openSavedAndLoad();
    signedIn("u2");
    rerender(<BoxCalculator />);
    expect(name()).toHaveValue("My Collection Box");
  });

  it.each(["Delete recipe Saved CAD box", "Stop sharing"])(
    "takes a question that was left open along: %s",
    (question) => {
      hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
      const { rerender } = render(<BoxCalculator />);
      openSavedAndLoad();
      fireEvent.click(screen.getByRole("button", { name: question }));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      for (const id of [null, "u2"]) {
        signedIn(id);
        rerender(<BoxCalculator />);
      }
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );

  it("survives storage that is blocked", () => {
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    render(<BoxCalculator />);
    build();
    expect(name()).toHaveValue("My find");
  });
});

describe("a shared link", () => {
  const CODE = "e".repeat(32);
  const waitForAnswer = () => {
    let resolve!: (answer: unknown) => void;
    hook.loadSharedRecipe.mockReturnValueOnce(new Promise<unknown>((r) => { resolve = r; }));
    return (answer: unknown) => act(async () => resolve(answer));
  };
  beforeEach(() => {
    mockSearch = new URLSearchParams(`recipe=${CODE}`);
  });

  it("says that it is loading, and keeps what was typed meanwhile (box-9)", async () => {
    const answer = waitForAnswer();
    render(<BoxCalculator />);
    expect(screen.getByText("Loading the shared recipe…")).toBeInTheDocument();
    type(name(), "Mine");
    type(retail(), "77");
    await answer(found({ name: "Theirs" }));
    expect(name()).toHaveValue("Mine");
    expect(retail()).toHaveValue("77");
    fireEvent.click(screen.getByRole("button", { name: "Open the shared recipe" }));
    expect(name()).toHaveValue("Theirs");
    fireEvent.click(screen.getByRole("button", { name: "Bring them back" }));
    expect(name()).toHaveValue("Mine");
  });

  it("can be tried again when the request failed, and is not called invalid (box-8, resilience-21)", async () => {
    hook.loadSharedRecipe.mockResolvedValueOnce({ status: "failed" });
    render(<BoxCalculator />);
    await act(async () => {});
    expect(screen.queryByText(/invalid/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("We could not load the shared recipe.");
    hook.loadSharedRecipe.mockResolvedValueOnce(found({ name: "Theirs" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(name()).toHaveValue("Theirs");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens before the prices do, and gets its set names later (box-7)", async () => {
    Object.assign(prices, { sets: [], loading: false, error: true, getPackPrice: () => null });
    hook.loadSharedRecipe.mockResolvedValue(found({ name: "Theirs" }));
    const { rerender } = render(<BoxCalculator />);
    await act(async () => {});
    expect(name()).toHaveValue("Theirs");
    expect(screen.getByRole("alert")).toHaveTextContent("We could not load the booster pack prices.");
    expect(screen.queryByText(/NAV unavailable/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(prices.reload).toHaveBeenCalled();
    Object.assign(prices, { sets: SETS, error: false, getPackPrice });
    rerender(<BoxCalculator />);
    expect(screen.getByRole("button", { name: "Remove Surging Sparks" })).toBeInTheDocument();
  });

  it("stops being called invalid when another recipe is opened (box-17)", async () => {
    hook.loadSharedRecipe.mockResolvedValue({ status: "missing" });
    render(<BoxCalculator />);
    await act(async () => {});
    expect(screen.getByText(/invalid or is no longer shared/)).toBeInTheDocument();
    openSavedAndLoad();
    expect(screen.queryByText(/invalid or is no longer shared/)).toBeNull();
  });

  it("comes back with the visitor's changes after signing in, also after an own draft", async () => {
    signedIn(null);
    mockSearch = new URLSearchParams();
    const first = render(<BoxCalculator />);
    type(name(), "My own");
    first.unmount();
    mockSearch = new URLSearchParams(`recipe=${CODE}`);
    hook.loadSharedRecipe.mockResolvedValue(found({ name: "Theirs" }));
    const visit = render(<BoxCalculator />);
    await act(async () => {});
    type(name(), "Theirs, changed");
    expect(screen.getByRole("link", { name: "Sign in to save" })).toHaveAttribute(
      "href",
      `/auth/login?next=${encodeURIComponent(`/box-calculator?recipe=${CODE}`)}`
    );
    visit.unmount();
    signedIn("u1");
    const back = render(<BoxCalculator />);
    await act(async () => {});
    expect(name()).toHaveValue("Theirs, changed");
    back.unmount();
    mockSearch = new URLSearchParams();
    render(<BoxCalculator />);
    expect(name()).toHaveValue("My own");
  });
});

it("does not show Saved! on a new form (box-17)", async () => {
  hook.saveRecipe.mockResolvedValue(done(SAVED));
  render(<BoxCalculator />);
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
  });
  expect(screen.getByRole("button", { name: "Saved!" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New" }));
  expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
});

it("ends Saved! also when the link is copied right after the save", async () => {
  const shared = { ...SAVED, shareCode: "d".repeat(32), isPublic: true };
  hook.savedRecipes = [shared];
  hook.saveRecipe.mockResolvedValue(done(shared));
  writeText.mockResolvedValue(undefined);
  render(<BoxCalculator />);
  openSavedAndLoad();
  for (const label of ["Update", "Copy share link"]) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });
  }
  expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Copied!" })).toBeInTheDocument();
});

it("says which sets cannot be valued (box-13)", () => {
  render(<BoxCalculator />);
  expect(screen.getByText(/Set not in the list\?.*Hidden Fates/)).toBeInTheDocument();
});

it.each([
  ["8", "Discount", "-C$2.00 (20.0%)", "20.0% below NAV"],
  ["10", "Difference", "C$0.00 (0.0%)", "At NAV"],
  ["12.5", "Premium", "+C$2.50 (25.0%)", "25.0% above NAV"],
])("shows a retail price of %s as %s %s (box-18)", (price, label, amount, badge) => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1) });
  openSavedAndLoad();
  type(retail(), price);
  const row = screen.getByRole("cell", { name: label }).closest("tr") as HTMLElement;
  expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(amount);
  expect(screen.getByText(badge)).toBeInTheDocument();
  expect(screen.getByText(/^Good Deal: 10% or more below NAV\. Overpriced: more than 5% above\./)).toBeInTheDocument();
  // The sign and the amount stay on one line.
  expect(within(row).getByText(amount.split(" ")[0])).toHaveClass("whitespace-nowrap");
});

describe("what a screen reader is told (keyboard-4)", () => {
  /** Everything that was put into the live region, one after the other. */
  const listen = () => {
    const region = document.querySelector('[aria-live="polite"]') as HTMLElement;
    const heard: string[] = [];
    new MutationObserver(() => {
      if (region.textContent) heard.push(region.textContent);
    }).observe(region, { childList: true, characterData: true, subtree: true });
    return heard;
  };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const wait = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

  it("the verdict, once the typing stops", async () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
    const heard = listen();
    add("2");
    await wait(1000);
    expect(heard.splice(0)).toEqual(["Surging Sparks: 2 packs."]);
    for (const text of ["1", "10", "10.5"]) {
      type(retail(), text);
      await wait(300);
    }
    expect(heard).toEqual([]);
    await wait(1000);
    expect(heard).toEqual(["Good Deal. 30.0% below NAV."]);
    fireEvent.click(screen.getByRole("button", { name: "Decrease Surging Sparks quantity" }));
    await wait(1000);
    expect(heard.at(-1)).toBe("Surging Sparks: 1 pack. Overpriced. 40.0% above NAV.");
    // The figures are the same: only the way the price is written changes.
    type(retail(), "10.50");
    await wait(1000);
    expect(heard).toHaveLength(2);
  });

  it("how many packs there are, once the pressing stops, and the verdict only when it changes", async () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
    const heard = listen();
    const press = (change: string) =>
      fireEvent.click(screen.getByRole("button", { name: `${change} Surging Sparks quantity` }));
    add("4");
    await wait(1000);
    press("Increase");
    press("Increase");
    await wait(300);
    press("Increase");
    await wait(1000);
    press("Decrease");
    press("Increase");
    await wait(1000);
    expect(heard).toEqual(["Surging Sparks: 4 packs.", "Surging Sparks: 7 packs.", "Surging Sparks: 7 packs."]);
  });

  it("why the verdict went away, and nothing when the packs did", async () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
    add("2");
    type(retail(), "10");
    await wait(1000);
    const heard = listen();
    type(retail(), "");
    await wait(1000);
    expect(heard.splice(0)).toEqual(["Enter the retail price to see whether this box is a good deal."]);
    type(retail(), "10");
    await wait(1000);
    expect(heard.splice(0)).toEqual(["Good Deal. 33.3% below NAV."]);
    // The field says what is wrong with it.
    type(retail(), "ten");
    await wait(1000);
    type(retail(), "10");
    await wait(1000);
    expect(heard.splice(0)).toEqual(["Good Deal. 33.3% below NAV."]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Surging Sparks" }));
    await wait(1000);
    expect(heard).toEqual([]);
  });

  it("nothing about packs of a recipe that made room for another", async () => {
    render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.5) });
    const heard = listen();
    add("4");
    openSavedAndLoad();
    await wait(1000);
    expect(heard).toEqual(["Overpriced. 900.0% above NAV."]);
  });

  it("that a recipe was saved, each time, that it is shared and that the link was copied", async () => {
    const shared = { ...SAVED, shareCode: "d".repeat(32), isPublic: true };
    hook.saveRecipe.mockResolvedValue(done(SAVED));
    hook.setRecipeSharing.mockImplementation(async (_id: number, on: boolean) => {
      hook.savedRecipes = [on ? shared : SAVED];
      return done(hook.savedRecipes[0]);
    });
    writeText.mockResolvedValue(undefined);
    render(<BoxCalculator />);
    openSavedAndLoad();
    await wait(1000);
    const heard = listen();
    const press = (label: RegExp) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: label }));
      });
    await press(/^Update$/);
    await wait(3000);
    await press(/^Update$/);
    await press(/^Make shareable$/);
    await press(/^Copy share link$/);
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop sharing" }));
    });
    expect(heard).toEqual([
      "Recipe saved.",
      "Recipe saved.",
      "This recipe is shared. You can copy its link.",
      "Link copied.",
      "Sharing stopped.",
    ]);
  });
});

it("keeps the keyboard on the quantity buttons at their limits (keyboard-7)", () => {
  render(<BoxCalculator />);
  add("2");
  const minus = screen.getByRole("button", { name: "Decrease Surging Sparks quantity" });
  minus.focus();
  fireEvent.click(minus);
  fireEvent.click(minus);
  expect(screen.getByText("1", { selector: "span" })).toBeInTheDocument();
  expect(minus).toHaveFocus();
  expect(minus).toBeEnabled();
  expect(minus).toHaveAttribute("aria-disabled", "true");
  add("99999");
  const plus = screen.getByRole("button", { name: "Increase Surging Sparks quantity" });
  expect(plus).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(plus);
  expect(screen.getByText("100000", { selector: "span" })).toBeInTheDocument();
});

it("gives the focus to New when the recipe is gone by the time sharing stops", async () => {
  hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
  hook.setRecipeSharing.mockImplementation(async () => {
    hook.savedRecipes = [];
    return failure("gone");
  });
  render(<BoxCalculator />);
  openSavedAndLoad();
  screen.getByRole("button", { name: "Stop sharing" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
  await act(async () => {
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop sharing" }));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "New" })).toHaveFocus();
});

it.each([
  ["Update", hook.saveRecipe],
  ["Make shareable", hook.setRecipeSharing],
  ["Stop sharing", hook.setRecipeSharing],
  ["Delete recipe Saved CAD box", hook.deleteRecipe],
])("gives the focus to New when %s finds the session ended", async (label, request) => {
  if (label === "Stop sharing") hook.savedRecipes = [{ ...SAVED, shareCode: "d".repeat(32), isPublic: true }];
  request.mockResolvedValue(failure("signedOut"));
  const { rerender } = render(<BoxCalculator />);
  openSavedAndLoad();
  const pressed = screen.getByRole("button", { name: label });
  pressed.focus();
  await act(async () => {
    fireEvent.click(pressed);
  });
  const dialog = screen.queryByRole("dialog");
  if (dialog) {
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^(Stop sharing|Delete recipe)$/ }));
    });
  }
  // The answer to this request comes first, and then the one about the session.
  expect(pressed).toHaveFocus();
  signedIn(null);
  rerender(<BoxCalculator />);
  expect(pressed).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "New" })).toHaveFocus();
});
