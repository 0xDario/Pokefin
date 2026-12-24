/**
 * hardenCookieOptions: every cookie the server writes (review F050).
 */
import { hardenCookieOptions } from "../cookieOptions";

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
// NODE_ENV is typed read-only, so it is set through Object.assign.
const setNodeEnv = (value: string | undefined) =>
  Object.assign(process.env, { NODE_ENV: value });

afterEach(() => setNodeEnv(ORIGINAL_NODE_ENV));

describe("hardenCookieOptions", () => {
  it("fills in safe defaults when no options are given", () => {
    expect(hardenCookieOptions(undefined)).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      path: "/",
    });
  });

  it("overrides an explicit httpOnly: false", () => {
    expect(hardenCookieOptions({ httpOnly: false }).httpOnly).toBe(true);
  });

  it("keeps the caller's sameSite, path, maxAge and domain", () => {
    expect(
      hardenCookieOptions({
        sameSite: "strict",
        path: "/auth",
        maxAge: 400,
        domain: "pokefin.ca",
      })
    ).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: "strict",
      path: "/auth",
      maxAge: 400,
      domain: "pokefin.ca",
    });
  });

  it("sets Secure in production, whatever the caller asked for", () => {
    setNodeEnv("production");
    expect(hardenCookieOptions().secure).toBe(true);
    expect(hardenCookieOptions({ secure: false }).secure).toBe(true);
  });
});
