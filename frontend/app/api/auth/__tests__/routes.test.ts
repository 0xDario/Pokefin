/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { AUTH_MESSAGES } from "../../../lib/authErrors";

const mockAuth = {
  signInWithPassword: jest.fn(),
  signUp: jest.fn(),
  getUser: jest.fn(),
  updateUser: jest.fn(),
  resetPasswordForEmail: jest.fn(),
  resend: jest.fn(),
  getSession: jest.fn(),
};
// The throwaway client update-password checks the current password with.
const mockProbe = { signInWithPassword: jest.fn(), signOut: jest.fn() };
jest.mock("@supabase/supabase-js", () => ({
  ...jest.requireActual("@supabase/supabase-js"),
  createClient: () => ({ auth: mockProbe }),
}));
/** What the database says about a username. */
const mockNameIsFree = jest.fn();
jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({
    auth: mockAuth,
    rpc: (fn: string, args: unknown) => ({ abortSignal: () => mockNameIsFree(fn, args) }),
  }),
}));
jest.mock("../../../lib/logger", () => ({ logSupabaseError: jest.fn() }));

import { logSupabaseError } from "../../../lib/logger";
import { POST as signIn } from "../sign-in/route";
import { POST as signUp } from "../sign-up/route";
import { POST as updatePassword } from "../update-password/route";
import { POST as forgotPassword } from "../forgot-password/route";
import { POST as resend } from "../resend-confirmation/route";

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`https://pokefin.ca${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pokefin-request": "1",
      origin: "https://pokefin.ca",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const GOOD_PASSWORD = "Correct-horse-battery-1";

beforeAll(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://pokefin.ca";
});
beforeEach(() => {
  jest.clearAllMocks();
  mockNameIsFree.mockResolvedValue({ data: true, error: null });
});

describe("sign-in", () => {
  it("rejects a missing captcha token with 400 and never calls Supabase", async () => {
    const res = await signIn(post("/api/auth/sign-in", { email: "a@b.co", password: "x" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(AUTH_MESSAGES.captchaRequired);
    expect(mockAuth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("maps invalid_credentials and never echoes the raw message", async () => {
    mockAuth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: "invalid_credentials", status: 400, message: "Invalid login credentials" },
    });
    const res = await signIn(post("/api/auth/sign-in", { email: "a@b.co", password: "x", captchaToken: "t" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: AUTH_MESSAGES.invalidCredentials, code: "invalidCredentials" });
  });
});

type Handler = (req: NextRequest) => Promise<Response>;

async function expectMessage(res: Response, status: number, key: keyof typeof AUTH_MESSAGES) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error: AUTH_MESSAGES[key], code: key });
}

describe("a JSON body of null", () => {
  it.each<[string, Handler]>([
    ["sign-in", signIn],
    ["sign-up", signUp],
    ["update-password", updatePassword],
    ["forgot-password", forgotPassword],
    ["resend-confirmation", resend],
  ])("%s answers 400, not 500", async (name, handler) => {
    const res = await handler(post(`/api/auth/${name}`, null));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid body" });
    for (const fn of Object.values(mockAuth)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("sign-in forwarding", () => {
  const ok = { data: { user: null, session: null }, error: null };

  it("ends what an earlier email link had opened: this visitor knows the password", async () => {
    mockAuth.signInWithPassword.mockResolvedValue(ok);
    const body = { email: "a@b.co", password: "x", captchaToken: "t" };
    const res = await signIn(post("/api/auth/sign-in", body, { cookie: "pf-recovery=u1; pf-choose-password=u1" }));
    expect(res.headers.get("set-cookie")).toMatch(/pf-recovery=;.*pf-choose-password=;/);
    expect((await signIn(post("/api/auth/sign-in", body))).headers.get("set-cookie")).toBeNull();
  });

  it("rejects a request without the CSRF header", async () => {
    const res = await signIn(
      post("/api/auth/sign-in", { email: "a@b.co", password: "x", captchaToken: "t" }, { "x-pokefin-request": "0" })
    );
    expect(res.status).toBe(403);
    expect(mockAuth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("forwards the captcha token and does not check password length", async () => {
    mockAuth.signInWithPassword.mockResolvedValue(ok);
    const res = await signIn(post("/api/auth/sign-in", { email: "a@b.co", password: "8charspw", captchaToken: "t" }));
    expect(res.status).toBe(200);
    expect(mockAuth.signInWithPassword).toHaveBeenCalledWith({
      email: "a@b.co",
      password: "8charspw",
      options: { captchaToken: "t" },
    });
  });
});

describe("sign-up", () => {
  const valid = { email: "a@b.co", password: GOOD_PASSWORD, username: "ash_ketchum", captchaToken: "t" };

  it.each(["ab", "x".repeat(33), "bad name"])("rejects username %p", async (username) => {
    await expectMessage(await signUp(post("/api/auth/sign-up", { ...valid, username })), 400, "invalidUsername");
    expect(mockAuth.signUp).not.toHaveBeenCalled();
  });

  it("drops the space that a phone keyboard adds to the username", async () => {
    mockAuth.signUp.mockResolvedValue({ data: {}, error: null });
    expect((await signUp(post("/api/auth/sign-up", { ...valid, username: " ash_ketchum " }))).status).toBe(200);
    expect(mockAuth.signUp.mock.calls[0][0].options.data).toEqual({ username: "ash_ketchum" });
  });

  it.each(["Short-pass1", "all-lowercase-pass"])("rejects password %p", async (password) => {
    await expectMessage(await signUp(post("/api/auth/sign-up", { ...valid, password })), 400, "weakPassword");
    expect(mockAuth.signUp).not.toHaveBeenCalled();
  });

  it("requires a captcha token", async () => {
    const res = await signUp(post("/api/auth/sign-up", { ...valid, captchaToken: undefined }));
    await expectMessage(res, 400, "captchaRequired");
    expect(mockAuth.signUp).not.toHaveBeenCalled();
  });

  it("sends the confirmation link through the server callback", async () => {
    mockAuth.signUp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    expect((await signUp(post("/api/auth/sign-up", valid))).status).toBe(200);
    const { options } = mockAuth.signUp.mock.calls[0][0];
    expect(options.emailRedirectTo).toBe("https://pokefin.ca/auth/callback?next=%2F");
    expect(options.data.username).toBe("ash_ketchum");
  });

  // For an address that already has an account the auth service makes a user up.
  it.each([
    ["/box-calculator?recipe=abc", "%2Fbox-calculator%3Frecipe%3Dabc", "86400"],
    ["https://evil.example", "", "0"],
    ["/auth/login", "", "0"],
    [undefined, "", "0"],
  ])("remembers where to go after confirming: %s", async (next, value, maxAge) => {
    mockAuth.signUp.mockResolvedValue({ data: {}, error: null });
    const res = await signUp(post("/api/auth/sign-up", { ...valid, next }));
    expect(res.headers.get("set-cookie")).toMatch(
      new RegExp(`^pf-return-to=${value}; Path=/auth;.*Max-Age=${maxAge};.*HttpOnly`, "i")
    );
  });

  it("does not pass on the returned user", async () => {
    mockAuth.signUp.mockResolvedValue({ data: { user: { id: "x", identities: [] }, session: null }, error: null });
    expect(await (await signUp(post("/api/auth/sign-up", valid))).json()).toEqual({ ok: true });
  });

  it("says that a password is too long", async () => {
    const res = await signUp(post("/api/auth/sign-up", { ...valid, password: `Ab1!${"x".repeat(80)}` }));
    await expectMessage(res, 400, "passwordTooLong");
  });

  it("refuses a taken username before the auth service sees the address", async () => {
    mockNameIsFree.mockResolvedValue({ data: false, error: null });
    await expectMessage(await signUp(post("/api/auth/sign-up", valid)), 409, "usernameTaken");
    expect(mockNameIsFree).toHaveBeenCalledWith("is_username_free", { p_username: "ash_ketchum" });
    expect(mockAuth.signUp).not.toHaveBeenCalled();
  });

  // Before migration 0057, or when the database does not answer.
  const unanswered = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
  const failed500 = {
    data: { user: null, session: null },
    error: { name: "AuthRetryableFetchError", status: 500, message: "Database error saving new user" },
  };
  it("goes ahead when it cannot ask about the username", async () => {
    mockNameIsFree.mockResolvedValue(unanswered);
    mockAuth.signUp.mockResolvedValue({ data: {}, error: null });
    expect((await signUp(post("/api/auth/sign-up", valid))).status).toBe(200);
  });

  it.each([
    ["the username may be taken", unanswered, 409, "usernameUnavailable"],
    ["the email could not be sent", { data: true, error: null }, 503, "signUpFailed"],
  ] as const)("explains a failure without leaking the database error: %s", async (_name, answer, status, key) => {
    mockNameIsFree.mockResolvedValue(answer);
    mockAuth.signUp.mockResolvedValue(failed500);
    await expectMessage(await signUp(post("/api/auth/sign-up", valid)), status, key);
  });

  // Only an address without a confirmed account can hit it.
  it("does not give an account away by the email rate limit, and tells the owner", async () => {
    jest.spyOn(Date, "now").mockReturnValue(1_798_372_800_000);
    const error = { code: "over_email_send_rate_limit", status: 429, message: "email rate limit exceeded" };
    mockAuth.signUp.mockResolvedValue({ data: {}, error: null });
    const known = await signUp(post("/api/auth/sign-up", { ...valid, next: "/compare" }));
    mockAuth.signUp.mockResolvedValue({ data: {}, error });
    const limited = await signUp(post("/api/auth/sign-up", { ...valid, next: "/compare" }));
    expect(limited.status).toBe(200);
    expect(await limited.json()).toEqual(await known.json());
    expect(limited.headers.get("set-cookie")).toBe(known.headers.get("set-cookie"));
    expect(logSupabaseError).toHaveBeenCalledWith("email_limit_reached", error);
    jest.restoreAllMocks();
  });

  // For the link in the email: was the account there before (authPassword.ts)?
  it("notes when somebody signed up here, without the address", async () => {
    mockAuth.signUp.mockResolvedValue({ data: {}, error: null });
    const before = Date.now();
    const cookie = (await signUp(post("/api/auth/sign-up", valid))).headers.get("set-cookie")!;
    const [, at, attributes] = /pf-sign-up=[0-9a-f]{16}\.(\d+);([^,]*,[^,]*)/.exec(cookie)!;
    expect(Number(at)).toBeGreaterThanOrEqual(before);
    expect(attributes).toMatch(/Path=\/auth;.*Max-Age=86400;.*HttpOnly/i);
    expect(cookie).not.toContain("a@b.co");
  });
});

describe("update-password", () => {
  const signedIn = { data: { user: { id: "u1", email: "ash@example.com" } }, error: null };
  const call = (body: unknown) => updatePassword(post("/api/auth/update-password", body));

  it("rejects a weak password before touching the session", async () => {
    await expectMessage(await call({ password: "Short-pass1" }), 400, "weakPassword");
    expect(mockAuth.getUser).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    mockAuth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expectMessage(await call({ password: GOOD_PASSWORD }), 401, "sessionExpired");
    expect(mockAuth.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    [new AuthRetryableFetchError("x", 503)],
    [new AuthApiError("x", 429, "over_request_rate_limit")],
  ])("does not call an outage an expired session", async (error) => {
    mockAuth.getUser.mockResolvedValue({ data: { user: null }, error });
    expect((await call({ password: GOOD_PASSWORD })).status).toBe(503);
  });

  it("refuses when the page shows another account", async () => {
    mockAuth.getUser.mockResolvedValue(signedIn);
    const res = await updatePassword(
      post("/api/auth/update-password", { password: GOOD_PASSWORD }, { "x-pokefin-account": "u2" })
    );
    await expectMessage(res, 409, "accountChanged");
    expect(mockAuth.updateUser).not.toHaveBeenCalled();
  });

  describe("with the current password", () => {
    const body = { password: GOOD_PASSWORD, currentPassword: "old-password-1", captchaToken: "t" };
    beforeEach(() => {
      mockAuth.getUser.mockResolvedValue(signedIn);
      mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: null });
      mockProbe.signInWithPassword.mockResolvedValue({ data: {}, error: null });
      mockProbe.signOut.mockResolvedValue({ error: null });
    });

    it("checks it before changing anything", async () => {
      expect((await call(body)).status).toBe(200);
      expect(mockProbe.signInWithPassword).toHaveBeenCalledWith({
        email: "ash@example.com",
        password: "old-password-1",
        options: { captchaToken: "t" },
      });
      expect(mockProbe.signOut).toHaveBeenCalledWith({ scope: "local" });
      expect(mockAuth.updateUser).toHaveBeenLastCalledWith({
        password: GOOD_PASSWORD,
        current_password: "old-password-1",
      });
    });

    it("changes nothing when it is wrong", async () => {
      mockProbe.signInWithPassword.mockResolvedValue({ error: { code: "invalid_credentials", status: 400 } });
      await expectMessage(await call(body), 400, "currentPasswordIncorrect");
      expect(mockAuth.updateUser).not.toHaveBeenCalled();
    });

    it("asks for it, and for the captcha", async () => {
      await expectMessage(await call({ password: GOOD_PASSWORD }), 400, "currentPasswordRequired");
      await expectMessage(await call({ ...body, captchaToken: undefined }), 400, "captchaRequired");
      expect(mockAuth.updateUser).not.toHaveBeenCalled();
    });

    it.each([
      ["current_password_invalid", "currentPasswordIncorrect"],
      ["current_password_mismatch", "currentPasswordIncorrect"],
      ["reauthentication_needed", "reauthenticationNeeded"],
    ] as const)("maps %s to a 400", async (code, key) => {
      mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: { code, status: 400 } });
      await expectMessage(await call(body), 400, key);
    });
  });

  describe("after a reset link", () => {
    const now = Math.floor(Date.now() / 1000);
    const session = (method: string, timestamp = now) => {
      const claims = Buffer.from(JSON.stringify({ amr: [{ method, timestamp }] })).toString("base64url");
      return { data: { session: { access_token: `x.${claims}.x` } }, error: null };
    };
    const fromLink = (userId = "u1") =>
      updatePassword(post("/api/auth/update-password", { password: GOOD_PASSWORD }, { cookie: `pf-recovery=${userId}` }));
    beforeEach(() => {
      mockAuth.getUser.mockResolvedValue(signedIn);
      mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: null });
    });

    it.each(["recovery", "otp", "email/signup"])("needs no current password, once (%s)", async (method) => {
      mockAuth.getSession.mockResolvedValue(session(method));
      const res = await fromLink();
      expect(res.status).toBe(200);
      expect(mockAuth.updateUser).toHaveBeenLastCalledWith({ password: GOOD_PASSWORD });
      expect(res.headers.get("set-cookie")).toMatch(/pf-recovery=;.*Max-Age=0/);
    });

    it("ends the choice of a new account's password, also when it is the one the account had", async () => {
      mockAuth.getSession.mockResolvedValue(session("otp"));
      const choose = (cookie: string) =>
        updatePassword(post("/api/auth/update-password", { password: GOOD_PASSWORD }, { cookie }));
      const both = "pf-recovery=u1; pf-choose-password=u1";
      expect((await choose(both)).headers.get("set-cookie")).toMatch(/pf-choose-password=;.*Max-Age=0/);

      mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: { code: "same_password", status: 422 } });
      const kept = await choose(both);
      expect(kept.status).toBe(200);
      expect(kept.headers.get("set-cookie")).toMatch(/pf-choose-password=;.*Max-Age=0/);
      await expectMessage(await choose("pf-recovery=u1; pf-choose-password=u2"), 422, "samePassword");
    });

    it.each([
      ["a session that began with a password", () => session("password"), "u1"],
      ["a link opened hours ago", () => session("recovery", now - 7200), "u1"],
      ["a link for another account", () => session("recovery"), "u2"],
    ])("does not let %s skip it", async (_name, answer, userId) => {
      mockAuth.getSession.mockResolvedValue(answer());
      await expectMessage(await fromLink(userId), 400, "currentPasswordRequired");
      expect(mockAuth.updateUser).not.toHaveBeenCalled();
    });

    it("still checks a current password that is given", async () => {
      mockAuth.getSession.mockResolvedValue(session("recovery"));
      const res = await updatePassword(
        post(
          "/api/auth/update-password",
          { password: GOOD_PASSWORD, currentPassword: "Not-my-password-1" },
          { cookie: "pf-recovery=u1" }
        )
      );
      // Goes down the checking path, which needs a captcha, instead of skipping it.
      await expectMessage(res, 400, "captchaRequired");
      expect(mockAuth.updateUser).not.toHaveBeenCalled();
    });
  });
});

describe("forgot-password", () => {
  const call = (body: unknown) => forgotPassword(post("/api/auth/forgot-password", body));

  it("requires a captcha token", async () => {
    await expectMessage(await call({ email: "a@b.co" }), 400, "captchaRequired");
    expect(mockAuth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("rejects a malformed email", async () => {
    await expectMessage(await call({ email: "not-an-email", captchaToken: "t" }), 400, "invalidEmail");
  });

  it("forwards the captcha token and a fixed redirect", async () => {
    mockAuth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    const res = await call({ email: "a@b.co", captchaToken: "t" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockAuth.resetPasswordForEmail).toHaveBeenCalledWith("a@b.co", {
      captchaToken: "t",
      redirectTo: "https://pokefin.ca/auth/callback?next=%2Fauth%2Freset-password",
    });
  });

  // Only an address with an account can hit that limit.
  it("does not give an account away by the email rate limit", async () => {
    mockAuth.resetPasswordForEmail.mockResolvedValue({
      data: {},
      error: { code: "over_email_send_rate_limit", status: 429 },
    });
    const res = await call({ email: "a@b.co", captchaToken: "t" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(logSupabaseError).toHaveBeenCalledWith("email_limit_reached", expect.anything());
  });
});

// The email service refuses the email, or takes too long. Only an address with
// an account gets that far.
describe.each([
  ["forgot-password", forgotPassword, "resetPasswordForEmail", "forgot_password_failed"],
  ["resend-confirmation", resend, "resend", "resend_confirmation_failed"],
] as const)("%s while the email service fails", (path, handler, method, event) => {
  const answer = async (error: object) => {
    mockAuth[method].mockResolvedValue({ data: {}, error });
    return handler(post(`/api/auth/${path}`, { email: "a@b.co", captchaToken: "t" }));
  };

  it.each([500, 504])("does not give an account away (%s), and tells the owner", async (status) => {
    const error = new AuthRetryableFetchError("Error sending email", status);
    const res = await answer(error);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(logSupabaseError).toHaveBeenCalledWith(event, error);
  });

  it.each([
    new AuthRetryableFetchError("fetch failed", 0),
    new AuthRetryableFetchError("Bad gateway", 502),
    new AuthApiError("Database error", 500, "unexpected_failure"),
  ])("still reports an auth service that does not work (%#)", async (error) => {
    await expectMessage(await answer(error), 500, "generic");
  });
});

describe("resend-confirmation", () => {
  const call = (body: unknown) => resend(post("/api/auth/resend-confirmation", body));

  it("requires an email address and a captcha token", async () => {
    await expectMessage(await call({ email: "nope", captchaToken: "t" }), 400, "invalidEmail");
    await expectMessage(await call({ email: "a@b.co" }), 400, "captchaRequired");
    expect(mockAuth.resend).not.toHaveBeenCalled();
  });

  it.each([
    ["sent", null],
    ["asked for too soon", { code: "over_email_send_rate_limit", status: 429 }],
  ])("answers the same when it was %s", async (_name, error) => {
    mockAuth.resend.mockResolvedValue({ data: {}, error });
    const res = await call({ email: "a@b.co", captchaToken: "t" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockAuth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "a@b.co",
      options: { captchaToken: "t", emailRedirectTo: "https://pokefin.ca/auth/callback?next=%2F" },
    });
  });

  it("passes on a refused captcha", async () => {
    mockAuth.resend.mockResolvedValue({ data: {}, error: { code: "captcha_failed", status: 400 } });
    await expectMessage(await call({ email: "a@b.co", captchaToken: "t" }), 400, "captchaFailed");
  });
});
