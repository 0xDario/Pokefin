import {
  EMPTY_FORM,
  asSent,
  changedParts,
  contentOf,
  formFromRecipe,
  isEdited,
  isNewer,
  parseAmount,
  parseQuantity,
  rebase,
  recipeFromForm,
  shownText,
  withCurrency,
  withSaved,
  type RecipeForm,
} from "../recipeForm";
import type { BoxRecipe } from "../types";

it.each([
  ["", 0], [".", 0], ["0", 0], ["0.", 0], ["0.05", 0.05], [".5", 0.5], ["45", 45], ["45.99", 45.99],
  ["45,99", 45.99], ["0,125", 0.13], ["012,345", null], ["352,068", 352068], ["1,234", 1234], ["1,234.50", 1234.5], ["1 234,50", 1234.5], ["1\u00a0234,50", 1234.5],
  ["$45", 45], ["C$45.99", 45.99], ["CA$45", 45], ["US$45", null], ["us $ 45", null], ["45 $", 45], ["19.999", 20],
  ["-5", null], ["abc", null], ["1.234,56", null], ["1e5", null], ["4.5.6", null], ["45,9,9", null],
])("reads %p as %p", (text, amount) => {
  expect(parseAmount(text, "CAD")).toBe(amount);
});

it.each([["US$45", 45], ["$45", 45], ["C$45", null], ["CA$45", null]])(
  "reads %p in a USD field as %p",
  (text, amount) => {
    expect(parseAmount(text, "USD")).toBe(amount);
  }
);

it.each([["", 1], ["0", 1], ["-3", 1], ["2.7", 2], ["36", 36], ["99999999", 100_000]])(
  "reads the quantity %p as %p",
  (text, quantity) => {
    expect(parseQuantity(text)).toBe(quantity);
  }
);

const form = (change: Partial<RecipeForm>): RecipeForm => ({ ...EMPTY_FORM, ...change });

it("converts what is shown, never what was typed", () => {
  const typed = { text: "39.99", currency: "CAD" } as const;
  expect(shownText(typed, "USD", 1.4377)).toBe("27.82");
  expect(shownText(typed, "CAD", 1.4377)).toBe("39.99");
  expect(shownText({ text: "", currency: "CAD" }, "USD", 1.4377)).toBe("");
});

it("keeps amounts in their currency while there is no rate", () => {
  const typed = form({ retail: { text: "45", currency: "CAD" }, amountsCurrency: "CAD" });
  expect(withCurrency(typed, "USD", null).amountsCurrency).toBe("CAD");
  expect(withCurrency(typed, "USD", 1.5).amountsCurrency).toBe("USD");
  // Nothing typed: the page follows the site.
  expect(withCurrency(form({ amountsCurrency: "CAD" }), "USD", 1.5).amountsCurrency).toBeNull();
});

it("takes an amount in the other currency once the form is in that currency", () => {
  const typed = form({ retail: { text: "US$45", currency: "CAD" }, amountsCurrency: "CAD" });
  // Not an amount yet, so there is nothing to convert.
  for (const rate of [1.5, null]) {
    const switched = withCurrency(typed, "USD", rate);
    expect(switched).toMatchObject({ retail: { text: "US$45", currency: "USD" }, amountsCurrency: "USD" });
    expect(recipeFromForm(switched, "USD", rate)).toMatchObject({ retailPrice: 45, currency: "USD" });
  }
});

it("saves mixed amounts in the currency that is shown, and others as typed", () => {
  const cad = { text: "45", currency: "CAD" } as const;
  const usd = { text: "10", currency: "USD" } as const;
  const none = { text: "", currency: "USD" } as const;
  expect(recipeFromForm(form({ retail: cad, promo: usd }), "CAD", 1.5)).toMatchObject({
    retailPrice: 45, promoValue: 15, currency: "CAD",
  });
  expect(recipeFromForm(form({ retail: cad, promo: none }), "USD", 1.5)).toMatchObject({
    retailPrice: 45, promoValue: 0, currency: "CAD",
  });
  expect(recipeFromForm(form({ retail: none, promo: none }), "USD", 1.5)).toMatchObject({ currency: "USD" });
  // Without a rate, one amount cannot be told in the currency of the other.
  expect(recipeFromForm(form({ retail: cad, promo: usd }), "CAD", null)).toBeNull();
  expect(recipeFromForm(form({ retail: cad, promo: none }), "USD", null)).toMatchObject({
    retailPrice: 45, currency: "CAD",
  });
});

it("knows an edit from the same content typed differently", () => {
  const saved = formFromRecipe({
    id: 1, name: "Box", retailPrice: 45.5, promoValue: 0, currency: "CAD",
    packs: [{ id: "a", setId: 7, quantity: 4 }],
  });
  expect(isEdited(saved)).toBe(false);
  expect(isEdited({ ...saved, name: " Box ", retail: { text: "45,5", currency: "CAD" } })).toBe(false);
  expect(isEdited({ ...saved, promo: { text: "0", currency: "USD" } })).toBe(false);
  expect(isEdited({ ...saved, retail: { text: "45.51", currency: "CAD" } })).toBe(true);
  expect(isEdited({ ...saved, retail: { text: "45.50", currency: "USD" } })).toBe(true);
  expect(isEdited({ ...saved, packs: [{ id: "a", setId: 7, quantity: 5 }] })).toBe(true);
});

it("opens in the currency of its amounts, and follows the site when it has none", () => {
  const recipe = { name: "Box", retailPrice: 45, promoValue: 0, currency: "CAD", packs: [] } as const;
  expect(formFromRecipe({ ...recipe, packs: [] }).amountsCurrency).toBe("CAD");
  expect(formFromRecipe({ ...recipe, packs: [], retailPrice: 0 }).amountsCurrency).toBeNull();
});

describe("on top of a version from another device", () => {
  const packs = (quantity: number) => [{ id: `q${quantity}`, setId: 7, quantity }];
  const v1: BoxRecipe = {
    id: 1, name: "R1", retailPrice: 45, promoValue: 0, currency: "CAD", packs: packs(4),
    shareCode: null, updatedAt: "2026-09-01T00:00:00.000001+00:00",
  };
  const v2: BoxRecipe = { ...v1, retailPrice: 99.99, packs: packs(6), updatedAt: "2026-09-01T00:01:00+00:00" };
  const open = formFromRecipe(v1);
  const cad = (text: string) => ({ text, currency: "CAD" as const });

  it("keeps what was changed here and takes the rest from there", () => {
    const mine = { ...open, name: "R1 Costco" };
    expect(changedParts(mine)).toEqual(["name"]);
    const { form: next, clashes } = rebase(mine, v2);
    expect(clashes).toEqual([]);
    expect(next).toMatchObject({ id: 1, name: "R1 Costco", retail: cad("99.99"), packs: v2.packs, updatedAt: v2.updatedAt });
    expect(changedParts(next)).toEqual(["name"]);
  });

  it("asks only about what both changed, in different ways", () => {
    const mine = { ...open, retail: cad("55"), packs: [{ ...open.packs[0], quantity: 6 }] };
    const { form: next, clashes } = rebase(mine, v2);
    // The packs are the same by now.
    expect(clashes).toEqual(["amounts"]);
    expect(next.packs).toBe(mine.packs);
    expect(changedParts(next)).toEqual(["amounts"]);
    // The currency belongs to the amounts.
    const usd = { text: "45", currency: "USD" as const };
    expect(rebase({ ...open, retail: usd }, v2).clashes).toEqual(["amounts"]);
  });

  it("does not take a save of its own, whose answer was lost, for another device's", () => {
    const sent = asSent({ ...open, retail: cad("99,99") }, "key", { ...v1, retailPrice: 99.99 });
    const mine = { ...sent, retail: cad("80") };
    expect(rebase(mine, { ...v2, packs: v1.packs }).clashes).toEqual([]);
    expect(rebase(mine, { ...v2, retailPrice: 70 }).clashes).toEqual(["amounts"]);
  });

  it("keeps a change that was taken back after a save without an answer", () => {
    const sent = asSent({ ...open, retail: cad("99.99") }, "key", { ...v1, retailPrice: 99.99 });
    const { form: next, clashes } = rebase({ ...sent, retail: open.retail }, { ...v2, packs: v1.packs });
    expect(clashes).toEqual([]);
    expect(next.retail.text).toBe("45");
    expect(changedParts(next)).toEqual(["amounts"]);
  });

  it("takes amounts in two currencies as saved when they were stored in one", () => {
    const mixed = { ...open, promo: { text: "10", currency: "USD" as const } };
    const stored = { ...v1, promoValue: 15, updatedAt: v2.updatedAt };
    const saved = withSaved(asSent(mixed, "key", stored), { recipe: stored, sent: contentOf(mixed) });
    expect(isEdited(saved)).toBe(false);
  });

  it("forgets what was sent once it goes on from a newer version", () => {
    const sent = asSent({ ...open, name: "R1 Costco" }, "key", { ...v1, name: "R1 Costco" });
    const onV2 = rebase(sent, v2).form;
    // The other device goes back to the price that was in that save.
    const back = { ...v2, retailPrice: 45, updatedAt: "2026-09-01T00:02:00+00:00" };
    expect(rebase({ ...onV2, retail: cad("70") }, back).clashes).toEqual(["amounts"]);
  });

  it("asks about everything that differs when nothing is known about the version", () => {
    expect(rebase({ ...open, baseline: "" }, v2).clashes).toEqual(["packs", "amounts"]);
  });

  it("shows what was stored, and keeps what was typed after Save", () => {
    const pressed = { ...open, name: "R1 Costco" };
    const typedOn = { ...pressed, name: "R1 Costco 2", retail: cad("99.990") };
    const saved = withSaved(typedOn, { recipe: { ...v2, name: "R1 Costco" }, sent: contentOf(pressed) });
    expect(saved).toMatchObject({ name: "R1 Costco 2", packs: v2.packs, updatedAt: v2.updatedAt });
    // The same amount stays as it was typed.
    expect(saved.retail.text).toBe("99.990");
    expect(changedParts(saved)).toEqual(["name"]);
  });

  it("does not go on from a saved version whose news was typed over after Save", () => {
    const pressed = { ...open, name: "R1 Costco" };
    const typedOn = asSent({ ...pressed, packs: packs(5) }, "key", { ...v1, name: "R1 Costco" });
    const merged = { ...v2, name: "R1 Costco" };
    const saved = withSaved(typedOn, { recipe: merged, sent: contentOf(pressed) });
    // Still what was typed, and the page asks about it.
    expect(saved).toMatchObject({ name: "R1 Costco", packs: typedOn.packs });
    expect(isNewer(merged, saved)).toBe(true);
    const { form: next, clashes } = rebase(saved, merged);
    expect(clashes).toEqual(["packs"]);
    expect(changedParts(next)).toEqual(["packs"]);
    expect(next.retail.text).toBe("99.99");
  });

  it("does not take its own amounts, stored in one currency, for another device's", () => {
    const mixed = { ...open, promo: { text: "10", currency: "USD" as const } };
    const stored = { ...v1, promoValue: 15, updatedAt: v2.updatedAt };
    const typedOn = { ...asSent(mixed, "key", stored), retail: cad("50") };
    const saved = withSaved(typedOn, { recipe: stored, sent: contentOf(mixed) });
    expect(saved).toMatchObject({ retail: cad("50"), updatedAt: v2.updatedAt });
    expect(isNewer(stored, saved)).toBe(false);
  });

  it("knows which version is newer", () => {
    expect(isNewer(v2, open)).toBe(true);
    expect(isNewer(v1, open)).toBe(false);
    expect(isNewer(v1, formFromRecipe(v2))).toBe(false);
    // From a browser that kept it before versions were kept.
    expect(isNewer(v1, { ...open, updatedAt: undefined })).toBe(true);
    expect(isNewer({ ...v1, updatedAt: undefined }, { ...open, updatedAt: undefined })).toBe(false);
  });
});
