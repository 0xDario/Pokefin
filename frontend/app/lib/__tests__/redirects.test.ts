import { loginPathWithNext, safeNextPath, safeReturnToPath } from "../redirects";

const REJECTED = [
  null,
  undefined,
  "",
  "//evil.com",
  "/\\evil.com",
  "%2F%2Fevil.com",
  "/%2F%2Fevil.com",
  "/%5Cevil.com",
  "https://evil.com",
  "javascript:alert(1)",
  "evil.com",
  "/%E0%A4%A",
  // Stripping the control characters leaves "///evil.com" and "//evil.com".
  "/\r\n//evil.com",
  "/\t/evil.com",
  // The browser drops "." and ".." (also written %2e) and is left with
  // "//evil.com", which leads to another site.
  "/.//evil.com",
  "/./\\evil.com",
  "/%2e//evil.com",
  "/%2E%2E//evil.com",
  "/portfolio/..//evil.com",
  "/portfolio/%2e%2e//evil.com?x=1#y",
  "/.//evil.com/%2e%2e/",
  "/%252e//evil.com",
  "/portfolio/..%2F%2Fevil.com",
  "/portfolio//evil.com",
  // Far longer than any address on the site.
  `/portfolio?x=${"a".repeat(3000)}`,
];

describe("safeNextPath", () => {
  it.each(REJECTED)("rejects %j", (raw) => {
    expect(safeNextPath(raw)).toBe("/");
  });

  it.each([
    ["/portfolio", "/portfolio"],
    ["/prices?q=elite%20trainer", "/prices?q=elite%20trainer"],
    ["/port\r\nfolio", "/portfolio"],
    // The OAuth callback routes password recovery through this one.
    ["/auth/reset-password", "/auth/reset-password"],
    // What comes back is the address the browser would end up at.
    ["/portfolio/../prices", "/prices"],
    ["/prices?from=//a\\b#//c", "/prices?from=//a\\b#//c"],
  ])("turns %j into %j", (raw, expected) => {
    expect(safeNextPath(raw)).toBe(expected);
  });
});

describe("safeReturnToPath", () => {
  it.each([
    ...REJECTED,
    "/auth",
    "/auth/login",
    "/auth/signup?x=1",
    "/%61uth/login",
    "/AUTH/login",
    "/api/account/export",
    "/portfolio/../auth/login",
    "/portfolio/%2e%2e/auth/login",
  ])("rejects %j", (raw) => {
    expect(safeReturnToPath(raw)).toBe("/");
  });

  it.each(["/portfolio", "/portfolio?tab=lots#top", "/authors", "/apiary"])("keeps %j", (raw) => {
    expect(safeReturnToPath(raw)).toBe(raw);
  });
});

describe("loginPathWithNext", () => {
  it.each([
    ["/portfolio", "/auth/login?next=%2Fportfolio"],
    ["/account", "/auth/login?next=%2Faccount"],
    ["/", "/auth/login"],
    ["//evil.com", "/auth/login"],
    ["/auth/signup", "/auth/login"],
  ])("sends %j to %j", (returnTo, expected) => {
    expect(loginPathWithNext(returnTo)).toBe(expected);
  });

  it("survives the round trip through the query string", () => {
    const query = loginPathWithNext("/portfolio?tab=lots").split("?")[1];
    expect(new URLSearchParams(query).get("next")).toBe("/portfolio?tab=lots");
  });
});
