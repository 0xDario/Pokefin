import { AUTH_MESSAGES, authMessage, isEmailLimit, mapAuthError, passwordRefusal } from "../authErrors";

describe("mapAuthError", () => {
  it.each([
    ["invalid_credentials", "invalidCredentials", 401],
    ["captcha_failed", "captchaFailed", 400],
    ["weak_password", "weakPassword", 422],
    ["email_not_confirmed", "emailNotConfirmed", 400],
    ["user_banned", "accountRefused", 403],
    ["current_password_required", "currentPasswordRequired", 400],
    ["current_password_invalid", "currentPasswordIncorrect", 400],
    ["current_password_mismatch", "currentPasswordIncorrect", 400],
    ["reauthentication_needed", "reauthenticationNeeded", 400],
  ] as const)("maps %s to %s", (code, key, status) => {
    expect(mapAuthError({ code, status: 400 }, "sign_in")).toEqual({
      status,
      body: { error: AUTH_MESSAGES[key], code: key },
    });
  });

  it("blames the username for a sign-up 500 only when nobody could ask whether it is free", () => {
    // auth-js turns every GoTrue 500 into this shape, with no `code`.
    const err = {
      name: "AuthRetryableFetchError",
      status: 500,
      message: "Database error saving new user",
    };
    expect(mapAuthError(err, "sign_up_unchecked")).toEqual(authMessage("usernameUnavailable", 409));
    expect(mapAuthError(err, "sign_up")).toEqual(authMessage("signUpFailed", 503));
    expect(mapAuthError(err, "sign_in")).toEqual(authMessage("generic", 500));
    for (const context of ["sign_up", "sign_up_unchecked"] as const) {
      expect(mapAuthError({ status: 503 }, context)).toEqual(authMessage("generic", 500));
      expect(mapAuthError({ status: 0 }, context)).toEqual(authMessage("generic", 500));
    }
  });

  it("names a leaked password as one, not as too short", () => {
    const weak = (reasons?: string[]) => mapAuthError({ code: "weak_password", status: 422, reasons }, "sign_up");
    expect(weak(["pwned"])).toEqual(authMessage("leakedPassword", 422));
    expect(weak(["length", "characters"])).toEqual(authMessage("weakPassword", 422));
    expect(weak()).toEqual(authMessage("weakPassword", 422));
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

it("never says that an address has an account", () => {
  for (const text of Object.values(AUTH_MESSAGES)) {
    expect(text).not.toMatch(/already (exists|registered)|email (address )?is (taken|registered)/i);
  }
});

it("says nothing about a banned account", () => {
  expect(AUTH_MESSAGES.accountRefused).not.toMatch(/suspend|ban|block/i);
});

it("knows the limit on emails by its code alone", () => {
  expect(isEmailLimit({ code: "over_email_send_rate_limit" })).toBe(true);
  expect(isEmailLimit({ code: "over_request_rate_limit" })).toBe(false);
});

it("names what is wrong with a password", () => {
  expect(passwordRefusal("Correct-horse-battery-1")).toBeNull();
  expect(passwordRefusal("short")).toEqual(authMessage("weakPassword", 400));
  expect(passwordRefusal(`Ab1!${"x".repeat(80)}`)).toEqual(authMessage("passwordTooLong", 400));
});

it("authMessage builds the response payload", () => {
  expect(authMessage("captchaRequired", 400)).toEqual({
    status: 400,
    body: { error: AUTH_MESSAGES.captchaRequired, code: "captchaRequired" },
  });
});
