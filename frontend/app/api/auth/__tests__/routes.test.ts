/** @jest-environment node */
import { NextRequest } from "next/server";
import { AUTH_MESSAGES } from "../../../lib/authErrors";

const mockAuth = {
  signInWithPassword: jest.fn(),
  signUp: jest.fn(),
  getUser: jest.fn(),
  updateUser: jest.fn(),
  resetPasswordForEmail: jest.fn(),
};
jest.mock("../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({ auth: mockAuth }),
}));
jest.mock("../../../lib/logger", () => ({ logSupabaseError: jest.fn() }));

import { POST as signIn } from "../sign-in/route";
import { POST as signUp } from "../sign-up/route";
import { POST as updatePassword } from "../update-password/route";
import { POST as forgotPassword } from "../forgot-password/route";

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
beforeEach(() => jest.clearAllMocks());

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
  ])("%s answers 400, not 500", async (name, handler) => {
    const res = await handler(post(`/api/auth/${name}`, null));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid body" });
    for (const fn of Object.values(mockAuth)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("sign-in forwarding", () => {
  const ok = { data: { user: null, session: null }, error: null };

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
    expect(options.emailRedirectTo).toBe("https://pokefin.ca/auth/callback");
    expect(options.data.username).toBe("ash_ketchum");
  });

  it("explains a taken username without leaking the database error", async () => {
    mockAuth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthRetryableFetchError", status: 500, message: "Database error saving new user" },
    });
    await expectMessage(await signUp(post("/api/auth/sign-up", valid)), 409, "usernameUnavailable");
  });
});

describe("update-password", () => {
  const signedIn = { data: { user: { id: "u1" } }, error: null };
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

  it("forwards the current password only when present", async () => {
    mockAuth.getUser.mockResolvedValue(signedIn);
    mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: null });
    await call({ password: GOOD_PASSWORD });
    expect(mockAuth.updateUser).toHaveBeenLastCalledWith({ password: GOOD_PASSWORD });
    await call({ password: GOOD_PASSWORD, currentPassword: "old-password-1" });
    expect(mockAuth.updateUser).toHaveBeenLastCalledWith({
      password: GOOD_PASSWORD,
      current_password: "old-password-1",
    });
  });

  it.each([
    ["current_password_mismatch", "currentPasswordIncorrect"],
    ["reauthentication_needed", "reauthenticationNeeded"],
  ] as const)("maps %s to a 400", async (code, key) => {
    mockAuth.getUser.mockResolvedValue(signedIn);
    mockAuth.updateUser.mockResolvedValue({ data: { user: null }, error: { code, status: 400 } });
    await expectMessage(await call({ password: GOOD_PASSWORD, currentPassword: "x" }), 400, key);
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

  it("maps the email rate limit", async () => {
    mockAuth.resetPasswordForEmail.mockResolvedValue({
      data: {},
      error: { code: "over_email_send_rate_limit", status: 429 },
    });
    await expectMessage(await call({ email: "a@b.co", captchaToken: "t" }), 429, "emailRateLimited");
  });
});
