import {
  clampNotes,
  isFiniteInRange,
  isValidPastDate,
  isValidPrice,
  isValidQuantity,
  isValidUsername,
  localDateKey,
  maxPurchaseDateKey,
  NOTES_MAX_LEN,
  PASSWORD_MIN_LENGTH,
  PASSWORD_TOO_LONG_MESSAGE,
  PASSWORD_TOO_SHORT_MESSAGE,
  PASSWORD_WEAK_MESSAGE,
  passwordProblem,
  PRICE_MAX,
  QUANTITY_MAX,
  stripControlChars,
  USERNAME_RE,
  utcDateKey,
} from "../validation";

describe("isFiniteInRange", () => {
  it("accepts finite numbers in range", () => {
    expect(isFiniteInRange(5, 0, 10)).toBe(true);
    expect(isFiniteInRange(0, 0, 10)).toBe(true);
    expect(isFiniteInRange(10, 0, 10)).toBe(true);
  });
  it("rejects out-of-range", () => {
    expect(isFiniteInRange(-1, 0, 10)).toBe(false);
    expect(isFiniteInRange(11, 0, 10)).toBe(false);
  });
  it("rejects Infinity and NaN", () => {
    expect(isFiniteInRange(Infinity, 0, 10)).toBe(false);
    expect(isFiniteInRange(-Infinity, 0, 10)).toBe(false);
    expect(isFiniteInRange(NaN, 0, 10)).toBe(false);
  });
  it("rejects non-numbers", () => {
    expect(isFiniteInRange("5" as unknown, 0, 10)).toBe(false);
    expect(isFiniteInRange(null, 0, 10)).toBe(false);
    expect(isFiniteInRange(undefined, 0, 10)).toBe(false);
  });
});

describe("isValidQuantity", () => {
  it("requires positive integer in bounds", () => {
    expect(isValidQuantity(1)).toBe(true);
    expect(isValidQuantity(100_000)).toBe(true);
    expect(isValidQuantity(0)).toBe(false);
    expect(isValidQuantity(-1)).toBe(false);
    expect(isValidQuantity(QUANTITY_MAX + 1)).toBe(false);
    expect(isValidQuantity(1.5)).toBe(false);
    expect(isValidQuantity(Infinity)).toBe(false);
  });
});

describe("isValidPrice", () => {
  it("accepts non-negative finite up to ceiling", () => {
    expect(isValidPrice(0)).toBe(true);
    expect(isValidPrice(100.5)).toBe(true);
    expect(isValidPrice(PRICE_MAX)).toBe(true);
    expect(isValidPrice(-1)).toBe(false);
    expect(isValidPrice(PRICE_MAX + 1)).toBe(false);
    expect(isValidPrice(Infinity)).toBe(false);
    expect(isValidPrice(NaN)).toBe(false);
  });
});

describe("clampNotes", () => {
  it("returns null for empty/whitespace/null", () => {
    expect(clampNotes("")).toBeNull();
    expect(clampNotes("   ")).toBeNull();
    expect(clampNotes(null)).toBeNull();
    expect(clampNotes(undefined)).toBeNull();
  });
  it("trims and truncates", () => {
    expect(clampNotes("  hello  ")).toBe("hello");
    const long = "a".repeat(NOTES_MAX_LEN + 100);
    expect(clampNotes(long)).toHaveLength(NOTES_MAX_LEN);
  });
  it("leaves nothing that the database refuses: half an emoji or a NUL", () => {
    const start = "a".repeat(NOTES_MAX_LEN - 1);
    expect(clampNotes(`${start}\u{1F600} more`)).toBe(start);
    expect(clampNotes("a\0b \uDE00 \u{1F600}")).toBe("ab  \u{1F600}");
    expect(clampNotes("\uD83D")).toBeNull();
  });
});

describe("isValidPastDate", () => {
  it("rejects malformed", () => {
    expect(isValidPastDate("not-a-date")).toBe(false);
    expect(isValidPastDate("2024-13-45")).toBe(false);
    expect(isValidPastDate(null as unknown)).toBe(false);
  });
  it("accepts a past date", () => {
    expect(isValidPastDate("2000-01-01")).toBe(true);
  });
  it("rejects a date before the first cards, such as the year 26", () => {
    expect(isValidPastDate("0026-01-15")).toBe(false);
    expect(isValidPastDate("1995-12-31")).toBe(false);
    expect(isValidPastDate("1996-01-01")).toBe(true);
  });
  it("rejects a future date", () => {
    const future = new Date();
    future.setFullYear(future.getFullYear() + 1);
    expect(isValidPastDate(future.toISOString().slice(0, 10))).toBe(false);
  });
});

describe("stripControlChars", () => {
  it("strips CR, LF, NUL, BEL, DEL", () => {
    expect(stripControlChars("ab\r\ncd")).toBe("abcd");
    expect(stripControlChars("a\x00b")).toBe("ab");
    expect(stripControlChars("x\x7Fy")).toBe("xy");
  });
  it("preserves printable ASCII", () => {
    expect(stripControlChars("/foo/bar?x=1")).toBe("/foo/bar?x=1");
  });
});

describe("passwordProblem", () => {
  it("mirrors the Supabase minimum of 12", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(passwordProblem("Abcdefghi1!")).toBe(PASSWORD_TOO_SHORT_MESSAGE); // 11
    expect(passwordProblem("Abcdefghij1!")).toBeNull(); // 12
  });
  it.each([
    ["no uppercase", "abcdefghij1!"],
    ["no lowercase", "ABCDEFGHIJ1!"],
    ["no number", "Abcdefghijk!"],
    ["no symbol", "Abcdefghij12"],
    ["a space is not a symbol", "Abcdefghij1 "],
    ["an accented letter is not a symbol", "Abcdefghij1é"],
  ])("rejects a long password with %s", (_name, pw) => {
    expect(passwordProblem(pw)).toBe(PASSWORD_WEAK_MESSAGE);
  });
  it("counts the maximum in bytes, as the auth service does", () => {
    expect(passwordProblem(`Ab1!${"x".repeat(68)}`)).toBeNull(); // 72
    expect(passwordProblem(`Ab1!${"x".repeat(69)}`)).toBe(PASSWORD_TOO_LONG_MESSAGE);
    expect(passwordProblem(`Ab1!${"é".repeat(34)}`)).toBeNull(); // 72 in 38 characters
    expect(passwordProblem(`Ab1!${"é".repeat(35)}`)).toBe(PASSWORD_TOO_LONG_MESSAGE);
  });
  it("accepts every symbol Supabase accepts", () => {
    for (const c of "!@#$%^&*()_+-=[]{};':\"\\|<>?,./`~") {
      expect(passwordProblem(`Abcdefghij1${c}`)).toBeNull();
    }
  });
});

describe("username rules", () => {
  it("accepts 3 to 32 letters, numbers and underscores", () => {
    for (const s of ["abc", "a_1", "x".repeat(32)]) expect(USERNAME_RE.test(s)).toBe(true);
  });
  it("rejects anything else", () => {
    for (const s of ["ab", "x".repeat(33), "bad name", "émile", ""]) expect(USERNAME_RE.test(s)).toBe(false);
    expect(isValidUsername(42)).toBe(false);
  });
});

describe("maxPurchaseDateKey", () => {
  it("uses the local day for an evening viewer west of UTC", () => {
    // 21:30 in Toronto on Sep 25 is 01:30 UTC on Sep 26.
    expect(maxPurchaseDateKey(new Date("2026-09-26T01:30:00Z"), "America/Toronto")).toBe("2026-09-25");
  });
  it("uses the UTC day for a morning viewer east of UTC", () => {
    // 05:00 in Tokyo on Sep 26 is 20:00 UTC on Sep 25; the DB would reject Sep 26.
    expect(maxPurchaseDateKey(new Date("2026-09-25T20:00:00Z"), "Asia/Tokyo")).toBe("2026-09-25");
  });
  it("agrees with UTC when the calendars agree", () => {
    expect(maxPurchaseDateKey(new Date("2026-09-25T12:00:00Z"), "America/Vancouver")).toBe("2026-09-25");
  });
});

describe("isValidPastDate with a max", () => {
  it("rejects a date after the given max", () => {
    expect(isValidPastDate("2026-09-26", "2026-09-25")).toBe(false);
    expect(isValidPastDate("2026-09-25", "2026-09-25")).toBe(true);
  });
  it("rejects impossible calendar dates", () => {
    expect(isValidPastDate("2026-02-31")).toBe(false);
  });
});

describe("date keys", () => {
  it("reads the calendar of the given zone, across a DST change", () => {
    expect(localDateKey(new Date("2026-03-08T06:59:00Z"), "America/Toronto")).toBe("2026-03-08");
    expect(utcDateKey(new Date("2026-09-26T01:30:00Z"))).toBe("2026-09-26");
  });
});
