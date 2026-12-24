import {
  EMPTY_FORM,
  formFromRecipe,
  isEdited,
  parseAmount,
  parseQuantity,
  recipeFromForm,
  shownText,
  withCurrency,
  type RecipeForm,
} from "../recipeForm";

it.each([
  ["", 0], [".", 0], ["0", 0], ["0.", 0], ["0.05", 0.05], [".5", 0.5], ["45", 45], ["45.99", 45.99],
  ["45,99", 45.99], ["1,234", 1234], ["1,234.50", 1234.5], ["1 234,50", 1234.5], ["1\u00a0234,50", 1234.5],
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
