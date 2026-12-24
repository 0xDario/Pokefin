import {
  SHARE_CODE_RE,
  parseRecipeId,
  parseRecipeWrite,
} from "../boxRecipes";

const VALID = {
  name: "  Surging Sparks ETB  ",
  retailPrice: 59.99,
  promoValue: 5,
  packs: [{ setId: 7, quantity: 9 }],
  currency: "CAD",
};

describe("parseRecipeWrite (create)", () => {
  it("maps camelCase to columns, trims the name and defaults is_public to false", () => {
    expect(parseRecipeWrite(VALID, "create")).toEqual({
      ok: true,
      value: {
        name: "Surging Sparks ETB",
        retail_price: 59.99,
        promo_value: 5,
        packs: [{ set_id: 7, quantity: 9 }],
        currency: "CAD",
        is_public: false,
      },
    });
  });

  it("never forwards share_code, user_id, id or timestamps", () => {
    const result = parseRecipeWrite(
      {
        ...VALID,
        shareCode: "1",
        share_code: "1",
        user_id: "someone-else",
        userId: "someone-else",
        id: 5,
        updated_at: "2020-01-01",
      },
      "create"
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.value).sort()).toEqual(
        ["currency", "is_public", "name", "packs", "promo_value", "retail_price"]
      );
    }
  });

  it.each([
    ["missing currency", { ...VALID, currency: undefined }],
    ["unknown currency", { ...VALID, currency: "EUR" }],
    ["empty name", { ...VALID, name: "   " }],
    ["201-character name", { ...VALID, name: "a".repeat(201) }],
    ["negative price", { ...VALID, retailPrice: -1 }],
    ["NaN promo", { ...VALID, promoValue: Number.NaN }],
    ["price above PRICE_MAX", { ...VALID, retailPrice: 1_000_001 }],
    ["no packs", { ...VALID, packs: [] }],
    ["51 packs", { ...VALID, packs: Array.from({ length: 51 }, (_, i) => ({ setId: i + 1, quantity: 1 })) }],
    ["fractional quantity", { ...VALID, packs: [{ setId: 1, quantity: 1.5 }] }],
    ["zero set id", { ...VALID, packs: [{ setId: 0, quantity: 1 }] }],
    ["string isPublic", { ...VALID, isPublic: "true" }],
  ])("rejects %s", (_label, body) => {
    expect(parseRecipeWrite(body, "create").ok).toBe(false);
  });

  it("counts code points like char_length(), not UTF-16 units", () => {
    // 200 emoji are 400 UTF-16 units but 200 characters to Postgres.
    expect(parseRecipeWrite({ ...VALID, name: "\u{1F525}".repeat(200) }, "create").ok).toBe(true);
  });

  it.each([null, "x", 42, [VALID]])("rejects a non-object body (%p)", (body) => {
    expect(parseRecipeWrite(body, "create")).toEqual({ ok: false, error: "Invalid body" });
  });
});

describe("parseRecipeWrite (update)", () => {
  it("writes only the fields that were sent (a Save never touches is_public)", () => {
    const result = parseRecipeWrite(VALID, "update");
    expect(result.ok).toBe(true);
    if (result.ok) expect("is_public" in result.value).toBe(false);
  });

  it("accepts a visibility-only change", () => {
    expect(parseRecipeWrite({ isPublic: true }, "update")).toEqual({
      ok: true,
      value: { is_public: true },
    });
  });

  it("rejects an empty update", () => {
    expect(parseRecipeWrite({ shareCode: "abc" }, "update")).toEqual({
      ok: false,
      error: "Nothing to update",
    });
  });
});

describe("parseRecipeId", () => {
  it.each([
    ["1", 1],
    ["9007199254740991", 9007199254740991],
  ])("accepts %s", (raw, id) => expect(parseRecipeId(raw)).toBe(id));

  it.each(["0", "-1", "01", "1.5", "abc", "", "9007199254740993", "1e3"])(
    "rejects %p",
    (raw) => expect(parseRecipeId(raw)).toBeNull()
  );
});

describe("SHARE_CODE_RE", () => {
  it("matches only 32 lowercase hex characters", () => {
    expect(SHARE_CODE_RE.test("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(SHARE_CODE_RE.test("0123456789ABCDEF0123456789ABCDEF")).toBe(false);
    expect(SHARE_CODE_RE.test("1")).toBe(false);
    expect(SHARE_CODE_RE.test("0123456789abcdef0123456789abcdef0")).toBe(false);
  });
});
