import { formatDateOnly } from "../formatDate";

describe("formatDateOnly", () => {
  // jest.config.js pins TZ to a zone behind UTC. On UTC the assertions below
  // also pass for the unpinned toLocaleDateString() this helper replaced, so
  // check first that the pin is really in effect.
  it("is exercised in a zone where UTC midnight is still the day before", () => {
    expect(new Date("2026-09-16T00:00:00Z").getDate()).toBe(15);
  });

  it("prints the stored day, not the viewer's evening before", () => {
    expect(formatDateOnly("2026-09-16")).toBe("Sep 16, 2026");
    expect(formatDateOnly("2026-07-17")).toBe("Jul 17, 2026");
  });

  it("does not slip into the previous month or year", () => {
    expect(formatDateOnly("2026-03-01")).toBe("Mar 1, 2026");
    expect(formatDateOnly("2026-01-01")).toBe("Jan 1, 2026");
  });

  it("reads the date part of a timestamp", () => {
    expect(formatDateOnly("2026-05-08T00:00:00")).toBe("May 8, 2026");
    expect(formatDateOnly("2026-05-08 23:59:59.123")).toBe("May 8, 2026");
  });

  it("says Unknown when there is no date to read", () => {
    expect(formatDateOnly(null)).toBe("Unknown");
    expect(formatDateOnly(undefined)).toBe("Unknown");
    expect(formatDateOnly("")).toBe("Unknown");
    expect(formatDateOnly("soon")).toBe("Unknown");
    expect(formatDateOnly("2026-9-16")).toBe("Unknown");
  });
});
