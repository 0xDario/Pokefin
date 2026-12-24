import { AUTH_MESSAGES, authMessage, mapAuthError } from "../authErrors";

describe("mapAuthError", () => {
  it.each([
    ["invalid_credentials", "invalidCredentials", 401],
    ["captcha_failed", "captchaFailed", 400],
    ["weak_password", "weakPassword", 422],
    ["email_not_confirmed", "emailNotConfirmed", 400],
    ["over_email_send_rate_limit", "emailRateLimited", 429],
    ["current_password_required", "currentPasswordRequired", 400],
    ["current_password_mismatch", "currentPasswordIncorrect", 400],
    ["reauthentication_needed", "reauthenticationNeeded", 400],
  ] as const)("maps %s to %s", (code, key, status) => {
    expect(mapAuthError({ code, status: 400 }, "sign_in")).toEqual({
      status,
      body: { error: AUTH_MESSAGES[key], code: key },
    });
  });

  it("reads a sign-up 500 as a taken username, and nothing else as one", () => {
    // auth-js turns every GoTrue 500 into this shape, with no `code`.
    const err = {
      name: "AuthRetryableFetchError",
      status: 500,
      message: "Database error saving new user",
    };
    expect(mapAuthError(err, "sign_up")).toEqual(authMessage("usernameUnavailable", 409));
    expect(mapAuthError(err, "sign_in")).toEqual(authMessage("generic", 500));
    expect(mapAuthError({ status: 503 }, "sign_up")).toEqual(authMessage("generic", 500));
    expect(mapAuthError({ status: 0 }, "sign_up")).toEqual(authMessage("generic", 500));
  });

  it("falls back by status for unknown codes", () => {
    expect(mapAuthError({ code: "new_code", status: 422 }, "sign_in")).toEqual(authMessage("generic", 422));
    expect(mapAuthError({ status: 429 }, "sign_in")).toEqual(authMessage("rateLimited", 429));
    expect(mapAuthError(null, "sign_in")).toEqual(authMessage("generic", 500));
  });

  it("never returns the raw message", () => {
    const raw = { code: "x", status: 400, message: "relation profiles violates ..." };
    expect(mapAuthError(raw, "sign_in").body.error).toBe(AUTH_MESSAGES.generic);
  });

  it("keeps a wrong current password out of the 401 range", () => {
    const err = { code: "invalid_credentials", status: 400 };
    expect(mapAuthError(err, "update_password")).toEqual(authMessage("currentPasswordIncorrect", 400));
    expect(mapAuthError(err, "sign_in")).toEqual(authMessage("invalidCredentials", 401));
  });

  it("does not resolve Object.prototype members", () => {
    for (const code of ["constructor", "toString"]) {
      expect(mapAuthError({ code, status: 400 }, "sign_in")).toEqual(authMessage("generic", 400));
    }
  });
});

it("authMessage builds the response payload", () => {
  expect(authMessage("captchaRequired", 400)).toEqual({
    status: 400,
    body: { error: AUTH_MESSAGES.captchaRequired, code: "captchaRequired" },
  });
});
