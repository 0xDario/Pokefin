import { DRAFT_KEY, DRAFT_MAX_AGE_MS, clearDraft, readDraft, writeDraft } from "../recipeDraft";
import { EMPTY_FORM } from "../recipeForm";

const form = {
  ...EMPTY_FORM,
  name: "Find",
  packs: [{ id: "a", setId: 7, quantity: 4 }],
  retail: { text: "45", currency: "CAD" as const },
  amountsCurrency: "CAD" as const,
};
const CODE = "a".repeat(32);

beforeEach(() => window.localStorage.clear());
afterEach(() => jest.restoreAllMocks());

it("gives back what was kept, until it is cleared", () => {
  writeDraft(null, { form, ownerId: null });
  expect(readDraft(null)).toEqual({ form: { ...form, id: undefined }, ownerId: null });
  clearDraft(null);
  expect(readDraft(null)).toBeNull();
});

it("keeps changes to a shared recipe apart, and only for that link", () => {
  writeDraft(null, { form, ownerId: null });
  writeDraft(CODE, { form: { ...form, name: "Theirs" }, ownerId: "u1" });
  expect(readDraft(null)?.form.name).toBe("Find");
  expect(readDraft(CODE)).toMatchObject({ form: { name: "Theirs" }, ownerId: "u1" });
  expect(readDraft("b".repeat(32))).toBeNull();
});

it("forgets an old one", () => {
  writeDraft(null, { form, ownerId: null });
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + DRAFT_MAX_AGE_MS + 1000);
  expect(readDraft(null)).toBeNull();
});

it.each([
  ["not JSON", "{"],
  ["another shape", JSON.stringify([1])],
  ["no form", JSON.stringify({ sharedCode: null, savedAt: 9e15, ownerId: null })],
  ["a bad quantity", JSON.stringify({ sharedCode: null, savedAt: 9e15, ownerId: null, form: { ...form, packs: [{ id: "a", setId: 7, quantity: -1 }] } })],
  ["a bad currency", JSON.stringify({ sharedCode: null, savedAt: 9e15, ownerId: null, form: { ...form, retail: { text: "4", currency: "EUR" } } })],
])("ignores what it cannot read: %s", (_what, stored) => {
  window.localStorage.setItem(DRAFT_KEY, stored);
  expect(readDraft(null)).toBeNull();
});
