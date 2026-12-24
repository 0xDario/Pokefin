import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import BoxCalculator from "../BoxCalculator";
import type { BoxRecipe } from "../types";

let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({
  useSearchParams: () => mockSearch,
}));

jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, sessionStatus: "authenticated" }),
}));

jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn().mockResolvedValue({ rate: 1.36, recordedAt: null }),
}));

const SETS = [{ id: 7, name: "Surging Sparks", code: "SSP", releaseDate: "2024-11-08" }];
const getPackPrice = () => 5;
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
  expect(screen.getByPlaceholderText("Recipe name...")).toHaveValue("My Collection Box");

  await act(async () => {
    pending[1]({ ...SAVED, id: undefined, name: "Current" });
  });
  expect(screen.getByPlaceholderText("Recipe name...")).toHaveValue("Current");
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
  expect(screen.getByPlaceholderText("Recipe name...")).toHaveValue("Saved CAD box");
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
    expect(screen.getByPlaceholderText("Recipe name...")).toHaveValue("Second box");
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
