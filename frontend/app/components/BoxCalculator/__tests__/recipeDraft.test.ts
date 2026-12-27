import {
  DRAFTS_MAX,
  DRAFT_MAX_AGE_MS,
  DRAFT_PREFIX,
  clearDraft,
  draftsFor,
  draftsInOtherTabs,
  holdDraft,
  readDraft,
  settleSave,
  writeDraft,
  type RecipeDraft,
} from "../recipeDraft";
import { EMPTY_FORM } from "../recipeForm";

const form = {
  ...EMPTY_FORM,
  name: "Find",
  packs: [{ id: "a", setId: 7, quantity: 4 }],
  retail: { text: "45", currency: "CAD" as const },
  amountsCurrency: "CAD" as const,
  saveKey: "0b0e7f6e-6f0f-4d8e-9f57-1f6b2f0c9a11",
};
const CODE = "a".repeat(32);
const draft = (id: string, change: Partial<RecipeDraft> = {}): RecipeDraft => ({
  id, form, ownerId: null, sharedCode: null, ...change,
});
const idsFor = (code: string | null) => draftsFor(code).map(({ id }) => id);

let now = 1_800_000_000_000;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  jest.spyOn(Date, "now").mockImplementation(() => (now += 1));
});
afterEach(() => jest.restoreAllMocks());

it("gives back what was kept, with the key of its first save, until it is cleared", () => {
  writeDraft(draft("one"));
  expect(readDraft("one")).toMatchObject({ form: { ...form, id: undefined }, ownerId: null });
  clearDraft("one");
  expect(readDraft("one")).toBeNull();
});

it("keeps every recipe apart, and gives the visitor's own before a shared one", () => {
  writeDraft(draft("own"));
  writeDraft(draft("newer"));
  writeDraft(draft("shared", { sharedCode: CODE }));
  window.sessionStorage.clear(); // as in a new tab
  expect(idsFor(null)).toEqual(["newer", "own", "shared"]);
  expect(idsFor(CODE)).toEqual(["shared"]);
  expect(idsFor("b".repeat(32))).toEqual([]);
  clearDraft("newer");
  expect(idsFor(null)).toEqual(["own", "shared"]);
});

it("gives a tab its own recipe first", () => {
  writeDraft(draft("this tab"));
  const other = JSON.stringify({ form, ownerId: null, sharedCode: null, savedAt: Date.now() });
  window.localStorage.setItem(`${DRAFT_PREFIX}other tab`, other);
  expect(idsFor(null)).toEqual(["this tab", "other tab"]);
});

it("forgets old ones, and the oldest when there are many", () => {
  for (let i = 0; i <= DRAFTS_MAX; i += 1) writeDraft(draft(`d${i}`));
  expect(draftsFor(null)).toHaveLength(DRAFTS_MAX);
  expect(readDraft("d0")).toBeNull();
  now += DRAFT_MAX_AGE_MS + 1000;
  expect(draftsFor(null)).toEqual([]);
});

const good = { form, ownerId: null, sharedCode: null, savedAt: 9e15 };
it.each([
  ["not JSON", "{"],
  ["another shape", JSON.stringify([1])],
  ["no form", JSON.stringify({ ...good, form: undefined })],
  ["a bad quantity", JSON.stringify({ ...good, form: { ...form, packs: [{ id: "a", setId: 7, quantity: -1 }] } })],
  ["a bad currency", JSON.stringify({ ...good, form: { ...form, retail: { text: "4", currency: "EUR" } } })],
])("ignores what it cannot read: %s", (_what, stored) => {
  window.localStorage.setItem(`${DRAFT_PREFIX}x`, stored);
  expect(readDraft("x")).toBeNull();
  expect(draftsFor(null)).toEqual([]);
});

it("drops a key that the server would refuse", () => {
  writeDraft(draft("one", { form: { ...form, saveKey: "nonsense" } }));
  expect(readDraft("one")?.form.saveKey).toBeUndefined();
});

it("forgets a recipe once it is saved, and keeps what was changed after that", () => {
  const recipe = {
    id: 5, name: "Find", retailPrice: 45, promoValue: 0, currency: "CAD" as const,
    packs: [{ id: "b", setId: 7, quantity: 4 }], updatedAt: "2026-09-01T00:00:00Z",
  };
  const saved = { recipe, sent: JSON.stringify(["Find", [[7, 4]], 0, [45, "CAD"]]) };
  writeDraft(draft("same"));
  writeDraft(draft("changed", { form: { ...form, name: "Find 2" } }));
  settleSave({ draftId: "same", saved });
  settleSave({ draftId: "changed", saved });
  settleSave({ draftId: "never kept", saved });
  expect(idsFor(null)).toEqual(["changed"]);
  // Together with the version it goes on top of.
  expect(readDraft("changed")?.form).toMatchObject({
    id: 5, name: "Find 2", updatedAt: recipe.updatedAt, baseline: saved.sent,
  });
});

describe("with web locks", () => {
  /** What the browser does with a lock: grant it once, until its promise ends. Name: page. */
  const names = new Map<string, string>();
  beforeEach(() => {
    names.clear();
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        async request(name: string, ...rest: unknown[]) {
          names.set(name, "this page");
          const answer = await (rest.at(-1) as () => Promise<unknown>)();
          // It is still listed for a while.
          setTimeout(() => names.delete(name), 5);
          return answer;
        },
        query: async () => ({ held: [...names].map(([name, clientId]) => ({ name, clientId })) }),
      },
    });
  });
  afterEach(() => Reflect.deleteProperty(navigator, "locks"));
  const elsewhere = () =>
    new Promise<string[]>((resolve) => draftsInOtherTabs((ids) => resolve([...ids])));

  it("tells the recipes of other tabs from the ones of this page", async () => {
    names.set(`${DRAFT_PREFIX}theirs`, "another page").set("another lock", "another page");
    const release = holdDraft("mine");
    expect(await elsewhere()).toEqual(["theirs"]);
    // Left, and asked again at once.
    release();
    expect(await elsewhere()).toEqual(["theirs"]);
    expect(names.has(`${DRAFT_PREFIX}mine`)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([...names.keys()]).toEqual([`${DRAFT_PREFIX}theirs`, "another lock"]);
  });

  it("goes on when the browser refuses", async () => {
    navigator.locks.query = () => Promise.reject(new DOMException("no", "SecurityError"));
    expect(await elsewhere()).toEqual([]);
  });
});
