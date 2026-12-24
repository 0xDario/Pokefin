const mockCaptureMessage = jest.fn();
const mockCaptureException = jest.fn();
jest.mock("@sentry/nextjs", () => ({
  captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

import { logCaughtError, logHttpFailure, logSupabaseError, logWarning } from "../logger";

describe("logSupabaseError", () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    spy.mockRestore();
  });

  it("logs only label, code, name, message - never details/hint", () => {
    logSupabaseError("test_failed", {
      message: "bad",
      code: "23505",
      name: "PostgrestError",
      // details / hint must NOT appear in the call
      details: "schema fragment exposing column types",
      hint: "use ON CONFLICT",
    } as unknown as Parameters<typeof logSupabaseError>[1]);
    expect(spy).toHaveBeenCalledWith("test_failed", {
      code: "23505",
      name: "PostgrestError",
      message: "bad",
    });
  });

  it("handles a null error", () => {
    logSupabaseError("test_null", null);
    expect(spy).toHaveBeenCalledWith("test_null", {
      code: "unknown",
      message: "no error object",
    });
  });

  it("truncates very long messages", () => {
    const msg = "x".repeat(500);
    logSupabaseError("test_long", { message: msg, code: "X" });
    const arg = spy.mock.calls[0][1];
    expect(arg.message).toHaveLength(300);
  });

  it("drops non-string fields", () => {
    logSupabaseError("test_dirty", {
      code: 123 as unknown,
      message: { nested: true } as unknown,
    });
    expect(spy).toHaveBeenCalledWith("test_dirty", {
      code: null,
      name: null,
      message: null,
    });
  });
});

describe("logCaughtError", () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    spy.mockRestore();
  });

  it("logs Error name + message but not stack", () => {
    const e = new TypeError("nope");
    logCaughtError("t", e);
    const arg = spy.mock.calls[0][1];
    expect(arg).toEqual({ name: "TypeError", message: "nope" });
    expect(arg.stack).toBeUndefined();
  });

  it("handles a thrown string", () => {
    logCaughtError("t", "raw");
    expect(spy).toHaveBeenCalledWith("t", { message: "raw" });
  });

  it("keeps the code and message of a thrown database error, which is a plain object", () => {
    logCaughtError("client_exchange_rate_failed", {
      code: "57014",
      message: "canceling statement due to statement timeout",
      details: "schema fragment",
      hint: null,
    });
    expect(spy).toHaveBeenCalledWith("client_exchange_rate_failed", {
      code: "57014",
      name: null,
      message: "canceling statement due to statement timeout",
    });
  });

  it("handles a thrown object", () => {
    logCaughtError("t", { weird: true });
    expect(spy).toHaveBeenCalledWith("t", { message: "non-error thrown" });
  });
});

// The logger loads Sentry with a dynamic import; let that promise settle.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Sentry reporting", () => {
  const saved = {
    pub: process.env.NEXT_PUBLIC_SENTRY_DSN,
    srv: process.env.SENTRY_DSN,
  };
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockCaptureMessage.mockClear();
    mockCaptureException.mockClear();
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    delete process.env.SENTRY_DSN;
  });
  afterEach(() => {
    errorSpy.mockRestore();
    if (saved.pub === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    else process.env.NEXT_PUBLIC_SENTRY_DSN = saved.pub;
    if (saved.srv === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = saved.srv;
  });

  it("reports nothing without a DSN", async () => {
    logSupabaseError("x_failed", { code: "1", message: "m" });
    logCaughtError("y_failed", new Error("boom"));
    logHttpFailure("z_failed", 503);
    await flush();
    expect(mockCaptureMessage).not.toHaveBeenCalled();
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("sends a Supabase error as an error-level message with only the safe fields", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    logSupabaseError("holding_insert_failed", {
      code: "23505",
      name: "PostgrestError",
      message: "duplicate key",
      details: "schema fragment",
      hint: "use ON CONFLICT",
    } as unknown as Parameters<typeof logSupabaseError>[1]);
    await flush();
    expect(mockCaptureMessage).toHaveBeenCalledWith("holding_insert_failed", {
      level: "error",
      extra: { code: "23505", name: "PostgrestError", message: "duplicate key" },
      fingerprint: ["holding_insert_failed", "23505"],
    });
  });

  it("does not report a mistyped password, but does report a failing captcha", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    logSupabaseError("sign_in_failed", { code: "invalid_credentials", message: "Invalid login credentials" });
    logSupabaseError("sign_in_failed", { code: "captcha_failed", message: "captcha protection" });
    await flush();
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith(
      "sign_in_failed",
      expect.objectContaining({ extra: expect.objectContaining({ code: "captcha_failed" }) })
    );
  });

  it("sends a caught Error with captureException and the label as a tag", async () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2"; // server-only DSN also enables it
    const err = new TypeError("fetch failed");
    logCaughtError("recipes_load_failed", err);
    await flush();
    expect(mockCaptureException).toHaveBeenCalledWith(err, {
      tags: { label: "recipes_load_failed" },
      fingerprint: ["{{ default }}", "recipes_load_failed"],
    });
  });

  it("does not report an aborted request", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    const abort = new Error("aborted");
    abort.name = "AbortError";
    logCaughtError("search_failed", abort);
    await flush();
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith("search_failed", { name: "AbortError", message: "aborted" });
  });

  it("reports HTTP 5xx but not 4xx", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    logHttpFailure("recipes_load_failed", 401);
    logHttpFailure("recipes_load_failed", 502);
    await flush();
    expect(errorSpy).toHaveBeenCalledWith("recipes_load_failed", { status: 401 });
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledWith("recipes_load_failed", {
      level: "error",
      extra: { status: 502 },
      fingerprint: ["recipes_load_failed", "502"],
    });
  });

  it("sends a thrown string and a non-Error value as messages, never as exceptions", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    logCaughtError("z_failed", "raw");
    logCaughtError("w_failed", { details: "schema fragment" });
    await flush();
    expect(mockCaptureMessage).toHaveBeenCalledWith("z_failed", {
      level: "error",
      extra: { message: "raw" },
      fingerprint: ["z_failed"],
    });
    expect(mockCaptureMessage).toHaveBeenCalledWith("w_failed", {
      level: "error",
      extra: { message: "non-error thrown" },
      fingerprint: ["w_failed"],
    });
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("never throws when the Sentry call itself fails", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    mockCaptureMessage.mockImplementationOnce(() => {
      throw new Error("sentry down");
    });
    expect(() => logHttpFailure("recipes_load_failed", 503)).not.toThrow();
    await flush();
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
  });
});

describe("logWarning", () => {
  it("warns on the console and never reports", async () => {
    mockCaptureMessage.mockClear();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    logWarning("supabase_env_missing", "unset");
    await flush();
    expect(warn).toHaveBeenCalledWith("supabase_env_missing", { message: "unset" });
    expect(mockCaptureMessage).not.toHaveBeenCalled();
    warn.mockRestore();
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  });
});
