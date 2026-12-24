import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";
import { currencyWrapper } from "../../../lib/testing/currency";

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearch,
}));

jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, sessionStatus: "authenticated" }),
}));

const SETS = [{ id: 7, name: "Surging Sparks", code: "SSP", releaseDate: "2024-11-08" }];
const getPackPrice = () => 5;
jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn(() => Promise.resolve(null)),
}));
jest.mock("../hooks/useBoosterBoxPrices", () => ({
  useBoosterPackPrices: () => ({ sets: SETS, loading: false, getPackPrice }),
}));

const SAVED: BoxRecipe = {
  id: 3,
  name: "Saved CAD box",
  retailPrice: 150,
  promoValue: 0,
  currency: "CAD",
  packs: [{ id: "p1", setId: 7, setName: "Surging Sparks", quantity: 2 }],
  shareCode: null,
  isPublic: false,
};

const hook = {
  savedRecipes: [SAVED],
  recipesLoading: false,
  recipesError: false,
  reloadRecipes: jest.fn(),
  saveRecipe: jest.fn(),
  setRecipeSharing: jest.fn(),
  deleteRecipe: jest.fn(),
  loadSharedRecipe: jest.fn(),
};
jest.mock("../hooks/useBoxRecipes", () => ({
  useBoxRecipes: () => hook,
}));

const writeText = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockSearch = new URLSearchParams();
  hook.savedRecipes = [SAVED];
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
  expect(retail()).toHaveValue(100);
  expect(promo()).toHaveValue(10);
  expect(screen.getByText("Retail / Sticker Price (USD)")).toBeInTheDocument();
  expect(verdict()).toBe(before);
  choose(/CAD/);
  expect(retail()).toHaveValue(150);
  expect(promo()).toHaveValue(15);
});

it.each([39.99, 100, 149.99, 199.99])("gives back the typed %p after a look in USD", (typed) => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.4377) });
  fireEvent.change(retail(), { target: { value: String(typed) } });
  choose(/USD/);
  expect(retail()).toHaveValue(Math.round((typed / 1.4377) * 100) / 100);
  choose(/CAD/);
  expect(retail()).toHaveValue(typed);
});

it.each([
  ["8", "Discount", "-C$2.00 (20.0%)"],
  ["10", "Discount", "C$0.00 (0.0%)"],
  ["12.5", "Premium", "+C$2.50 (25.0%)"],
])("shows a retail price of %s as %s %s", (retail, label, amount) => {
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1) });
  openSavedAndLoad();
  fireEvent.change(screen.getByLabelText(/Retail/), { target: { value: retail } });
  const row = screen.getByRole("cell", { name: label }).closest("tr") as HTMLElement;
  expect(within(row).getAllByRole("cell")[1]).toHaveTextContent(amount);
  // The sign and the amount stay on one line.
  expect(within(row).getByText(amount.split(" ")[0])).toHaveClass("whitespace-nowrap");
});

it("saves the price as typed after a look in USD, and keeps an edit made there", async () => {
  hook.savedRecipes = [{ ...SAVED, retailPrice: 149.99, promoValue: 5 }];
  hook.saveRecipe.mockResolvedValue(SAVED);
  render(<BoxCalculator />, { wrapper: currencyWrapper("CAD", 1.4377) });
  openSavedAndLoad();
  choose(/USD/);
  expect(retail()).toHaveValue(104.33);
  fireEvent.change(promo(), { target: { value: "10" } });
  // The edit does not turn the other amount into a converted one.
  choose(/CAD/);
  expect(promo()).toHaveValue(14.38);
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
  expect(retail()).toHaveValue(150);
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
  expect(retail()).toHaveValue(150);
  expect(screen.getByText("Retail / Sticker Price (CAD)")).toBeInTheDocument();
});

it("saves with the display currency and without isPublic (F055, F059)", async () => {
  hook.saveRecipe.mockResolvedValue({ ...SAVED, shareCode: null });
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
  hook.setRecipeSharing.mockResolvedValue({ ...SAVED, shareCode: "d".repeat(32), isPublic: true });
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
  const pending: Array<(r: BoxRecipe | null) => void> = [];
  hook.loadSharedRecipe.mockImplementation(
    () => new Promise<BoxRecipe | null>((resolve) => { pending.push(resolve); })
  );
  const { rerender } = render(<BoxCalculator />);
  expect(hook.loadSharedRecipe).toHaveBeenCalledTimes(1);

  // The ?recipe= value changes before the first answer arrives.
  mockSearch = new URLSearchParams(`recipe=${"f".repeat(32)}`);
  rerender(<BoxCalculator />);
  expect(hook.loadSharedRecipe).toHaveBeenCalledTimes(2);

  await act(async () => {
    pending[0]({ ...SAVED, id: undefined, name: "Stale" });
  });
  // Without the cancelled flag this would read "Stale".
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("My Collection Box");

  await act(async () => {
    pending[1]({ ...SAVED, id: undefined, name: "Current" });
  });
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Current");
});

it("does not overwrite a recipe the visitor started before the shared one arrived (F116)", async () => {
  mockSearch = new URLSearchParams(`recipe=${"e".repeat(32)}`);
  let resolveShared: (r: BoxRecipe | null) => void = () => {};
  hook.loadSharedRecipe.mockImplementation(
    () => new Promise<BoxRecipe | null>((resolve) => { resolveShared = resolve; })
  );
  render(<BoxCalculator />);
  openSavedAndLoad(); // the form now holds 1 pack
  await act(async () => {
    resolveShared({ ...SAVED, id: undefined, name: "Late" });
  });
  expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Saved CAD box");
});

it("says so when a shared link does not resolve", async () => {
  mockSearch = new URLSearchParams(`recipe=${"e".repeat(32)}`);
  hook.loadSharedRecipe.mockResolvedValue(null);
  render(<BoxCalculator />);
  await waitFor(() =>
    expect(screen.getByText(/invalid or is no longer shared/)).toBeInTheDocument()
  );
});

describe("an answer that arrives after the form moved on", () => {
  /** Load the saved recipe, start `action`, click New, then let it answer. */
  async function answerAfterNew(request: jest.Mock, buttonName: string, answer: BoxRecipe) {
    let resolve!: (r: BoxRecipe) => void;
    request.mockReturnValue(new Promise<BoxRecipe>((r) => { resolve = r; }));
    render(<BoxCalculator />);
    openSavedAndLoad();
    fireEvent.click(screen.getByRole("button", { name: buttonName }));
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    await act(async () => resolve(answer));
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

  it("does not clear a recipe opened while another one was being deleted", async () => {
    let resolve!: (deleted: boolean) => void;
    hook.deleteRecipe.mockReturnValue(new Promise<boolean>((r) => { resolve = r; }));
    hook.savedRecipes = [SAVED, { ...SAVED, id: 4, name: "Second box" }];
    render(<BoxCalculator />);
    openSavedAndLoad();
    fireEvent.click(screen.getAllByTitle("Delete recipe")[0]);
    fireEvent.click(screen.getByText("Second box"));
    await act(async () => resolve(true));
    expect(screen.getByPlaceholderText("Recipe name…")).toHaveValue("Second box");
  });
});

it("runs one save or sharing change at a time", async () => {
  // Overlapping answers for one recipe could replace a new share code with an old null.
  let resolve!: (r: BoxRecipe) => void;
  hook.saveRecipe.mockReturnValue(new Promise<BoxRecipe>((r) => { resolve = r; }));
  hook.setRecipeSharing.mockReturnValue(new Promise<BoxRecipe>(() => {}));
  render(<BoxCalculator />);
  openSavedAndLoad();
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(screen.getByRole("button", { name: "Make shareable" })).toBeDisabled();
  await act(async () => resolve(SAVED));
  fireEvent.click(screen.getByRole("button", { name: "Make shareable" }));
  expect(screen.getByRole("button", { name: "Saved!" })).toBeDisabled();
  // Reopening the recipe must not unlock Save while the change is running.
  fireEvent.click(screen.getByText("Saved CAD box"));
  expect(screen.getByRole("button", { name: "Saved!" })).toBeDisabled();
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

it("reports a failed save on the button and inline", async () => {
  hook.saveRecipe.mockResolvedValue(null);
  render(<BoxCalculator />);
  openSavedAndLoad();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
  });
  expect(screen.getByRole("button", { name: "Save failed" })).toBeInTheDocument();
  expect(screen.getByText("We couldn't save this recipe. Please try again.")).toBeInTheDocument();
});

it("asks in a dialog before it stops sharing", async () => {
  const confirmSpy = jest.spyOn(window, "confirm").mockImplementation(() => true);
  const shared = { ...SAVED, id: 4, name: "Shared box", shareCode: "d".repeat(32), isPublic: true };
  hook.savedRecipes = [shared];
  hook.setRecipeSharing.mockResolvedValue({ ...shared, shareCode: null, isPublic: false });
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
  let resolve!: (r: BoxRecipe | null) => void;
  hook.setRecipeSharing.mockReturnValue(new Promise<BoxRecipe | null>((r) => { resolve = r; }));
  render(<BoxCalculator />);
  fireEvent.click(screen.getByText(/Show saved recipes/));
  fireEvent.click(screen.getByText("Shared box"));
  fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
  const dialog = screen.getByRole("dialog", { name: "Stop sharing this recipe?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop sharing" }));
  expect(within(dialog).getByRole("button", { name: "Stopping…" })).toBeDisabled();
  await act(async () => resolve(null));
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
