/**
 * AuthContext: session state from /api/auth/me (user + profile), with
 * sessionStatus that only changes on an authoritative answer (F063),
 * debounced focus refresh, and stable identities (F058). AuthContext must
 * not import app/lib/supabase (F001): the mock below fails the file if it does.
 */
import React from "react";
import { AUTH_MESSAGES } from "../../lib/authErrors";
import { ACCOUNT_REQUEST_LIMIT_MS, SESSION_CHECK_LIMIT_MS } from "../../lib/authLimits";
import { NETWORK_ERROR_MESSAGE } from "../../lib/userMessages";
import { act, render, screen, waitFor } from "@testing-library/react";
import { resetSellerSessionForTests, updateSellerSession } from "../../compare/sellerSession";
import { writeDraft } from "../../components/BoxCalculator/recipeDraft";
import { EMPTY_FORM } from "../../components/BoxCalculator/recipeForm";
import {
  AuthProvider,
  PASSWORD_ANSWER_LOST,
  FOCUS_REFRESH_MIN_INTERVAL_MS,
  FAILED_RETRY_MIN_INTERVAL_MS,
  SIGNING_OUT_NOTICE_AFTER_MS,
  UNKNOWN_RETRY_DELAYS_MS,
  useAuth,
} from "../AuthContext";

jest.mock("../../lib/supabase", () => {
  throw new Error("AuthContext must not import app/lib/supabase (anonymous browser client)");
});

let mockPath = "/portfolio";
jest.mock("next/navigation", () => ({ usePathname: () => mockPath }));
/** Where the visitor is: for the provider, and in the address bar. */
function openPath(path: string) {
  mockPath = path;
  window.history.replaceState(null, "", path);
}

type Auth = ReturnType<typeof useAuth>;

const fetchMock = jest.fn();
let now = 1_000_000;

// Fresh object per call, so identity tests are meaningful.
function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(JSON.stringify(body)),
  };
}

const ME_SIGNED_IN = {
  user: { id: "u1", email: "ash@example.com" },
  profile: { id: "u1", username: "ash", email: "ash@example.com" },
};

function meCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === "/api/auth/me").length;
}

function lastCallTo(url: string) {
  const call = [...fetchMock.mock.calls].reverse().find(([u]) => u === url);
  if (!call) throw new Error(`no call to ${url}`);
  return call as [string, RequestInit];
}

beforeAll(() => {
  global.fetch = fetchMock as unknown as typeof fetch;
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse(200, { user: null, profile: null }));
  now = 1_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => now);
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  // Reset every test: restoreAllMocks does not undo defineProperty.
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function TestConsumer({ onRender }: { onRender?: (auth: Auth) => void }) {
  const auth = useAuth();
  onRender?.(auth);
  return (
    <div>
      <span data-testid="loading">{String(auth.loading)}</span>
      <span data-testid="status">{auth.sessionStatus}</span>
      <span data-testid="user">{auth.user?.email ?? "no-user"}</span>
      <span data-testid="profile">{auth.profile?.username ?? "no-profile"}</span>
    </div>
  );
}

async function renderAndSettle(onRender?: (auth: Auth) => void) {
  render(
    <AuthProvider>
      <TestConsumer onRender={onRender} />
    </AuthProvider>
  );
  await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"));
}

async function focusAfter(ms: number) {
  now += ms;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

// Let every pending fetch/json promise settle and React apply the result.
// A macrotask runs after all queued microtasks.
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("transient failures never sign the user out (F063)", () => {
  it.each([
    ["network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["503", async () => jsonResponse(503, { error: "Session check unavailable" })],
    // Our route never says these: they come from something in between.
    ["401", async () => jsonResponse(401, { error: "Unauthorized" })],
    ["a firewall's 403", async () => ({ ok: false, status: 403, json: async () => { throw new Error("html"); } })],
    ["an answer that is not ours", async () => jsonResponse(200, { status: "ok" })],
    ["429", async () => ({ ok: false, status: 429, json: async () => { throw new Error("text/plain"); } })],
  ])("keeps the signed-in state on %s during a focus refresh", async (_label, failure) => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await renderAndSettle();
    await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("ash"));

    fetchMock.mockImplementationOnce(failure as () => Promise<unknown>);
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    await waitFor(() => expect(meCalls()).toBe(2));
    await flush(); // the failure must be fully handled before we assert

    expect(screen.getByTestId("status")).toHaveTextContent("authenticated");
    expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");
    expect(screen.getByTestId("profile")).toHaveTextContent("ash");
  });

  it("stays unknown (not anonymous) when the very first check fails", async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await renderAndSettle();
    expect(screen.getByTestId("status")).toHaveTextContent("unknown");
  });
});

describe("focus refresh debounce", () => {
  it("ignores focus within the interval and refreshes after it", async () => {
    await renderAndSettle();
    expect(meCalls()).toBe(1);
    await focusAfter(10_000);
    expect(meCalls()).toBe(1);
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS);
    await waitFor(() => expect(meCalls()).toBe(2));
  });

  it("does not refresh while the document is hidden", async () => {
    await renderAndSettle();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    expect(meCalls()).toBe(1);
  });
});

describe("identity stability (F058)", () => {
  it("does not re-render consumers when /api/auth/me returns equal data", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const renders: Auth[] = [];
    await renderAndSettle((auth) => renders.push(auth));
    await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("ash"));
    const count = renders.length;
    const last = renders[renders.length - 1];

    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    await waitFor(() => expect(meCalls()).toBe(2));
    await flush();

    expect(renders.length).toBe(count);
    expect(renders[renders.length - 1].user).toBe(last.user);
    expect(renders[renders.length - 1].profile).toBe(last.profile);
  });
});

describe("generation guard", () => {
  it("a slow boot answer cannot undo a sign-in", async () => {
    let resolveBoot!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { resolveBoot = r; }));
    let auth!: Auth;
    render(
      <AuthProvider>
        <TestConsumer onRender={(a) => { auth = a; }} />
      </AuthProvider>
    );
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/auth/sign-in"
        ? jsonResponse(200, { user: ME_SIGNED_IN.user })
        : jsonResponse(200, ME_SIGNED_IN)
    );
    await act(async () => {
      await auth.signIn("ash@example.com", "pw", "captcha");
    });
    await act(async () => {
      resolveBoot(jsonResponse(200, { user: null, profile: null }));
    });
    await waitFor(() => expect(screen.getByTestId("profile")).toHaveTextContent("ash"));
    expect(screen.getByTestId("status")).toHaveTextContent("authenticated");
  });
});

async function goOnline(ms: number) {
  now += ms;
  await act(async () => {
    window.dispatchEvent(new Event("online"));
  });
}

function setVisibility(value: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
}

function setOnLine(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });
}

/** Render, settle, and hand back a getter for the latest context value. */
async function renderAuth() {
  let auth!: Auth;
  await renderAndSettle((a) => { auth = a; });
  return () => auth;
}

const status = () => screen.getByTestId("status");
const body = (init: RequestInit) => JSON.parse(init.body as string);

function expectJsonPost(init: RequestInit, method = "POST") {
  expect(init.method).toBe(method);
  const headers = init.headers as Record<string, string>;
  expect(headers["x-pokefin-request"]).toBe("1");
  expect(headers["Content-Type"]).toBe("application/json");
}

/** Answer one URL differently and /api/auth/me with `me`. */
function route(url: string, answer: () => unknown, me: unknown = ME_SIGNED_IN) {
  fetchMock.mockImplementation(async (u: string) => (u === url ? answer() : jsonResponse(200, me)));
}

describe("boot", () => {
  it("goes from unknown to anonymous", async () => {
    const seen: string[] = [];
    await renderAndSettle((a) => seen.push(`${a.sessionStatus}:${a.loading}`));
    expect(seen[0]).toBe("unknown:true");
    expect(status()).toHaveTextContent("anonymous");
  });

  it("gets user and profile from one request", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await renderAndSettle();
    expect(status()).toHaveTextContent("authenticated");
    expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");
    expect(screen.getByTestId("profile")).toHaveTextContent("ash");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 402, 403, 429, 503])("stays unknown on %d, and knows whether waiting helps", async (code) => {
    fetchMock.mockImplementation(async () => jsonResponse(code, { error: "no" }));
    const auth = await renderAuth();
    expect(status()).toHaveTextContent("unknown");
    expect(screen.getByTestId("user")).toHaveTextContent("no-user");
    expect(auth().tooManyRequests).toBe(code === 429);
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await act(async () => { await auth().refreshSession(); });
    expect(auth().tooManyRequests).toBe(false);
  });

  // Firefox, with all cookies blocked.
  it("works in a browser that denies the channel to the other tabs", async () => {
    const scope = globalThis as { BroadcastChannel?: unknown };
    const saved = scope.BroadcastChannel;
    scope.BroadcastChannel = class { constructor() { throw new DOMException("The operation is insecure.", "SecurityError"); } };
    try {
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      const { unmount } = render(<AuthProvider><TestConsumer /></AuthProvider>);
      await flush();
      expect(status()).toHaveTextContent("authenticated");
      unmount();
    } finally {
      scope.BroadcastChannel = saved;
    }
  });
});

describe("later answers", () => {
  beforeEach(() => fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN)));

  it("signs out when the server says there is no user", async () => {
    await renderAndSettle();
    fetchMock.mockImplementationOnce(async () => jsonResponse(200, { user: null, profile: null }));
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    await waitFor(() => expect(status()).toHaveTextContent("anonymous"));
    expect(screen.getByTestId("profile")).toHaveTextContent("no-profile");
  });

  it("keeps the profile when only the profile read failed", async () => {
    await renderAndSettle();
    fetchMock.mockImplementationOnce(async () =>
      jsonResponse(200, { user: ME_SIGNED_IN.user, profile: null, profileError: true })
    );
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    await flush();
    expect(meCalls()).toBe(2);
    expect(screen.getByTestId("profile")).toHaveTextContent("ash");
  });
});

describe("when a refresh is sent", () => {
  it("shares one request between two focus events in a tick", async () => {
    await renderAndSettle();
    let resolve!: (v: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((r) => { resolve = r; }));
    now += FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(meCalls()).toBe(2);
    await act(async () => resolve(jsonResponse(200, { user: null, profile: null })));
  });

  it("does not debounce an explicit refreshSession()", async () => {
    const auth = await renderAuth();
    now += 1_000;
    await act(async () => { await auth().refreshSession(); });
    expect(meCalls()).toBe(2);
  });

  it("does not refresh on focus while offline", async () => {
    await renderAndSettle();
    setOnLine(false);
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    expect(meCalls()).toBe(1);
  });

  it("retries as soon as the connection returns after a failed check", async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await renderAndSettle();
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await goOnline(FAILED_RETRY_MIN_INTERVAL_MS - 1);
    expect(meCalls()).toBe(1);
    await goOnline(3_000);
    await flush();
    expect(meCalls()).toBe(2);
    expect(status()).toHaveTextContent("authenticated");
  });

  it("applies the normal limit to online events after a good check", async () => {
    await renderAndSettle();
    await goOnline(5_000);
    expect(meCalls()).toBe(1);
    await goOnline(26_000);
    expect(meCalls()).toBe(2);
  });

  it("ignores online events while hidden", async () => {
    await renderAndSettle();
    setVisibility("hidden");
    await goOnline(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    expect(meCalls()).toBe(1);
  });
});

describe("signIn", () => {
  it("POSTs the credentials, signs in at once, then loads the profile", async () => {
    const auth = await renderAuth();
    let resolveMe!: (v: unknown) => void;
    fetchMock.mockImplementation((url: string) =>
      url === "/api/auth/sign-in"
        ? Promise.resolve(jsonResponse(200, { user: ME_SIGNED_IN.user }))
        : new Promise((r) => { resolveMe = r; })
    );
    let result: { error: unknown } | undefined;
    await act(async () => { result = await auth().signIn("ash@example.com", "pw", "captcha"); });
    expect(result!.error).toBeNull();
    const [, init] = lastCallTo("/api/auth/sign-in");
    expectJsonPost(init);
    expect(body(init)).toEqual({ email: "ash@example.com", password: "pw", captchaToken: "captcha" });
    expect(status()).toHaveTextContent("authenticated");
    expect(screen.getByTestId("profile")).toHaveTextContent("no-profile");
    await act(async () => resolveMe(jsonResponse(200, ME_SIGNED_IN)));
    expect(screen.getByTestId("profile")).toHaveTextContent("ash");
  });

  it("returns the server's message on failure", async () => {
    const auth = await renderAuth();
    route("/api/auth/sign-in", () => jsonResponse(401, { error: "Incorrect email or password." }));
    let result: { error: { message: string } | null } = { error: null };
    await act(async () => { result = await auth().signIn("a@b.co", "bad"); });
    expect(result.error?.message).toBe("Incorrect email or password.");
    expect(status()).toHaveTextContent("anonymous");
  });

  const NO_SESSION = { user: null, profile: null, hadSession: false };
  const signInAnd = async (me: unknown) => {
    const auth = await renderAuth();
    route("/api/auth/sign-in", () => jsonResponse(200, { user: ME_SIGNED_IN.user }), me);
    await act(async () => { await auth().signIn("a@b.co", "pw"); });
    await flush();
    return auth;
  };

  it("says so when the browser did not keep the session", async () => {
    const auth = await signInAnd(NO_SESSION);
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().sessionNotice).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("your browser blocks cookies. Allow cookies for this site");
    // Trying again takes it away until the answer is there.
    route("/api/auth/sign-in", () => jsonResponse(200, { user: ME_SIGNED_IN.user }));
    await act(async () => { await auth().signIn("a@b.co", "pw"); });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("finds that out from the first check that gets an answer", async () => {
    const auth = await renderAuth();
    route("/api/auth/sign-in", () => jsonResponse(200, { user: ME_SIGNED_IN.user }));
    fetchMock.mockImplementation(async (url: string) =>
      url === "/api/auth/sign-in" ? jsonResponse(200, { user: ME_SIGNED_IN.user }) : jsonResponse(503, {})
    );
    await act(async () => { await auth().signIn("a@b.co", "pw"); });
    await flush();
    expect(status()).toHaveTextContent("authenticated");
    expect(screen.queryByRole("alert")).toBeNull();
    fetchMock.mockImplementation(async () => jsonResponse(200, NO_SESSION));
    await act(async () => { await auth().refreshSession(); });
    expect(screen.getByRole("alert")).toHaveTextContent("your browser blocks cookies");
  });

  it.each([
    ["the session ended", [], { ...NO_SESSION, hadSession: true }],
    ["the visitor was signed in for a while", [ME_SIGNED_IN], NO_SESSION],
  ])("does not blame cookies when %s", async (_name, before, last) => {
    const auth = await signInAnd(before[0] ?? last);
    fetchMock.mockImplementation(async () => jsonResponse(200, last));
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("anonymous");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("signUp", () => {
  it("does not treat an unconfirmed account as signed in", async () => {
    const auth = await renderAuth();
    route("/api/auth/sign-up", () => jsonResponse(200, { user: { id: "new", email: "new@example.com" } }), {
      user: null,
      profile: null,
    });
    await act(async () => { await auth().signUp("new@example.com", "pw", "newuser", "captcha"); });
    await flush();
    const [, init] = lastCallTo("/api/auth/sign-up");
    expectJsonPost(init);
    expect(body(init)).toEqual({
      email: "new@example.com",
      password: "pw",
      username: "newuser",
      captchaToken: "captcha",
    });
    expect(meCalls()).toBe(2);
    expect(status()).toHaveTextContent("anonymous");
  });
});

describe("signOut", () => {
  beforeEach(() => fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN)));

  it("POSTs and clears the session", async () => {
    const auth = await renderAuth();
    await act(async () => { await auth().signOut(); });
    expectJsonPost(lastCallTo("/api/auth/sign-out")[1]);
    expect(status()).toHaveTextContent("anonymous");
    expect(screen.getByTestId("user")).toHaveTextContent("no-user");
    expect(screen.getByTestId("profile")).toHaveTextContent("no-profile");
    expect(auth().signedOutHere).toBe(true);
  });

  it("is not what happened when the server ends the session", async () => {
    const auth = await renderAuth();
    route("/api/auth/me", () => jsonResponse(200, { user: null, profile: null, hadSession: true }));
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().signedOutHere).toBe(false);
    expect(auth().sessionNotice).toBe("session_ended");
  });

  // The focus check and the refused save arrive together, in either order.
  it("tells more exactly what became of a change when that is known a moment later", async () => {
    const auth = await renderAuth();
    route("/none", () => null, { user: null, profile: null, hadSession: false });
    await act(async () => { await auth().refreshSession(); });
    expect(auth().sessionNotice).toBe("session_ended");
    await act(async () => { auth().sessionEnded(); });
    await flush();
    expect(auth().sessionNotice).toBe("nothing_changed");
    await act(async () => { await auth().refreshSession(); });
    expect(auth().sessionNotice).toBe("nothing_changed");
  });

  it("never explains a sign-out here as an ended session, whatever was refused then", async () => {
    const auth = await renderAuth();
    route("/api/auth/sign-out", () => jsonResponse(200, { ok: true }), { user: null, profile: null, hadSession: false });
    await act(async () => { await auth().signOut(); });
    await act(async () => { auth().sessionEnded(); });
    await flush();
    expect(auth().sessionNotice).toBeNull();
  });

  it("is not what happened when the browser lost the cookie either", async () => {
    const auth = await renderAuth();
    route("/none", () => null, { user: null, profile: null, hadSession: false });
    await act(async () => { await auth().refreshSession(); });
    expect(auth().sessionNotice).toBe("session_ended");
  });

  it.each([
    ["the request fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the server refuses it", () => jsonResponse(429, { error: "x" })],
  ])("stays signed in and says so when %s", async (_label, answer) => {
    const auth = await renderAuth();
    route("/api/auth/sign-out", answer);
    let result: { error: string | null } | undefined;
    await act(async () => { result = await auth().signOut(); });
    expect(result!.error).toMatch(/you are still signed in/);
    expect(status()).toHaveTextContent("authenticated");
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't sign you out");

    route("/api/auth/sign-out", () => jsonResponse(200, { ok: true }));
    await act(async () => { await auth().signOut(); });
    expect(status()).toHaveTextContent("anonymous");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not say that it failed once a check has found the visitor signed out", async () => {
    const auth = await renderAuth();
    let loseAnswer!: (error: Error) => void;
    fetchMock.mockImplementation((url: string) =>
      url === "/api/auth/sign-out"
        ? new Promise((_resolve, reject) => { loseAnswer = reject; })
        : Promise.resolve(jsonResponse(200, { user: null, profile: null }))
    );
    let signingOut!: ReturnType<Auth["signOut"]>;
    act(() => { signingOut = auth().signOut(); });
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("anonymous");
    let result: { error: string | null } | undefined;
    await act(async () => {
      loseAnswer(new TypeError("Failed to fetch"));
      result = await signingOut;
    });
    expect(result).toEqual({ error: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops a refresh that started while signing out", async () => {
    const auth = await renderAuth();
    let resolveOut!: (v: unknown) => void;
    let resolveMe!: (v: unknown) => void;
    fetchMock.mockImplementation(
      (url: string) =>
        new Promise((r) => {
          if (url === "/api/auth/sign-out") resolveOut = r;
          else resolveMe = r;
        })
    );
    await act(async () => {
      const p = auth().signOut();
      void auth().refreshSession();
      resolveOut(jsonResponse(200, { ok: true }));
      await p;
      resolveMe(jsonResponse(200, ME_SIGNED_IN));
    });
    await flush();
    expect(status()).toHaveTextContent("anonymous");
  });
});

describe("updatePassword", () => {
  it.each([
    ["without the current password", ["newSecurePassword123"], { password: "newSecurePassword123" }],
    [
      "with the current password",
      ["newSecurePassword123", "oldPassword12"],
      { password: "newSecurePassword123", currentPassword: "oldPassword12" },
    ],
  ] as Array<[string, [string, string?], object]>)("POSTs %s", async (_label, args, expected) => {
    const auth = await renderAuth();
    let result: { error: unknown } | undefined;
    await act(async () => { result = await auth().updatePassword(...args); });
    expect(result!.error).toBeNull();
    const [, init] = lastCallTo("/api/auth/update-password");
    expectJsonPost(init);
    expect(body(init)).toEqual(expected);
    expect(status()).toHaveTextContent("anonymous");
  });

  // The change may have been saved. "Try again" then ends in "your current
  // password is incorrect", as if the old one had broken.
  it.each([
    ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch")), PASSWORD_ANSWER_LOST],
    ["the server gives up", () => jsonResponse(504, "<html>"), "We couldn't change your password. Please try again."],
  ])("remembers that a change may have been saved when %s", async (_name, answer, first) => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const change = async (reply: () => unknown) => {
      route("/api/auth/update-password", reply);
      let message: string | undefined;
      await act(async () => { message = (await auth().updatePassword("new", "old")).error?.message; });
      return message;
    };
    const refusal = (code: "currentPasswordIncorrect" | "samePassword") => () =>
      jsonResponse(400, { error: AUTH_MESSAGES[code], code });
    expect(await change(refusal("currentPasswordIncorrect"))).toBe(AUTH_MESSAGES.currentPasswordIncorrect);
    expect(await change(answer)).toBe(first);
    expect(await change(refusal("currentPasswordIncorrect"))).toMatch(/earlier change may have been saved/);
    expect(await change(refusal("samePassword"))).toMatch(/This is already your password/);
    // Until a change is confirmed.
    expect(await change(() => jsonResponse(200, { ok: true }))).toBeUndefined();
    expect(await change(refusal("samePassword"))).toBe(AUTH_MESSAGES.samePassword);
  });
});

describe("a change that is refused because the session has ended", () => {
  const signedIn = async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    await waitFor(() => expect(status()).toHaveTextContent("authenticated"));
    return auth;
  };
  const NOBODY = { user: null, profile: null };
  const expired = () =>
    jsonResponse(401, { error: AUTH_MESSAGES.sessionExpired, code: "sessionExpired" });

  it.each<[string, string, (auth: Auth) => unknown]>([
    ["a password", "/api/auth/update-password", (auth) => auth.updatePassword("new", "old")],
    ["a username", "/api/profile", (auth) => auth.updateUsername("ash_k")],
    ["anything else", "/none", (auth) => auth.sessionEnded()],
  ])("is remembered for the login form (%s)", async (_name, url, change) => {
    const auth = await signedIn();
    route(url, expired, NOBODY);
    await act(async () => { await change(auth()); });
    await flush();
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().sessionNotice).toBe("nothing_changed");
  });

  it("says what an import that was going on needs, if there was one", async () => {
    const auth = await signedIn();
    route("/none", expired, NOBODY);
    await act(async () => { auth().sessionEnded("import_stopped"); });
    await flush();
    expect(auth().sessionNotice).toBe("import_stopped");
  });

  it("does not claim that nothing was changed after a password change without an answer", async () => {
    const auth = await signedIn();
    route("/api/auth/update-password", () => Promise.reject(new TypeError("Failed to fetch")), ME_SIGNED_IN);
    await act(async () => { await auth().updatePassword("new", "old"); });
    route("/api/auth/update-password", expired, NOBODY);
    await act(async () => { await auth().updatePassword("new", "old"); });
    await flush();
    expect(auth().sessionNotice).toBe("password_unclear");
  });
});

describe("resetPassword", () => {
  it("POSTs the email and captcha token", async () => {
    const auth = await renderAuth();
    let result: { error: unknown } | undefined;
    await act(async () => { result = await auth().resetPassword("reset@example.com", "captcha-r"); });
    expect(result!.error).toBeNull();
    const [, init] = lastCallTo("/api/auth/forgot-password");
    expectJsonPost(init);
    expect(body(init)).toEqual({ email: "reset@example.com", captchaToken: "captcha-r" });
  });

  it("returns the server's message, or a network error", async () => {
    const auth = await renderAuth();
    const message = "Too many emails requested. Please wait a few minutes and try again.";
    route("/api/auth/forgot-password", () => jsonResponse(429, { error: message }));
    let result: { error: { message: string } | null } = { error: null };
    await act(async () => { result = await auth().resetPassword("a@b.co", "t"); });
    expect(result.error?.message).toBe(message);
    route("/api/auth/forgot-password", () => Promise.reject(new TypeError("Failed to fetch")));
    await act(async () => { result = await auth().resetPassword("a@b.co", "t"); });
    expect(result.error?.message).toBe(NETWORK_ERROR_MESSAGE);
  });
});

describe("updateUsername", () => {
  beforeEach(() => fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN)));

  async function save(answer: () => unknown) {
    const auth = await renderAuth();
    route("/api/profile", answer);
    let result: { error: string | null } | undefined;
    await act(async () => { result = await auth().updateUsername("ash_k"); });
    return result!.error;
  }

  it("PATCHes and shows the saved name", async () => {
    const error = await save(() => jsonResponse(200, { profile: { ...ME_SIGNED_IN.profile, username: "ash_k" } }));
    expect(error).toBeNull();
    const [, init] = lastCallTo("/api/profile");
    expectJsonPost(init, "PATCH");
    expect(body(init)).toEqual({ username: "ash_k" });
    expect(screen.getByTestId("profile")).toHaveTextContent("ash_k");
  });

  it.each([
    ["409", () => jsonResponse(409, { error: "Username is taken" }), "Username is taken"],
    [
      "429 (plain text)",
      () => ({ ok: false, status: 429, json: async () => { throw new Error("text/plain"); } }),
      AUTH_MESSAGES.rateLimited,
    ],
    ["a network error", () => Promise.reject(new TypeError("x")), NETWORK_ERROR_MESSAGE],
  ])("keeps the old name on %s", async (_label, answer, message) => {
    expect(await save(answer)).toBe(message);
    expect(screen.getByTestId("profile").textContent).toBe("ash");
    expect(status()).toHaveTextContent("authenticated");
  });

  it.each([
    ["taken", () => jsonResponse(409, { error: "Username is taken" }), true],
    ["not allowed", () => jsonResponse(400, { error: "x" }), true],
    ["fine, but the server failed", () => jsonResponse(500, { error: "x" }), false],
    ["for another account", () => jsonResponse(409, { error: "x", code: "accountChanged" }), false],
  ])("says whether the name is to blame when it is %s", async (_label, answer, refused) => {
    const auth = await renderAuth();
    route("/api/profile", answer);
    let result: { refused?: boolean } | undefined;
    await act(async () => { result = await auth().updateUsername("ash_k"); });
    expect(result!.refused).toBe(refused);
  });

  it("is not undone by a session check that read the old name", async () => {
    const auth = await renderAuth();
    let resolveMe!: (v: unknown) => void;
    fetchMock.mockImplementation((url: string) =>
      url === "/api/profile"
        ? Promise.resolve(jsonResponse(200, { profile: { ...ME_SIGNED_IN.profile, username: "ash_k" } }))
        : new Promise((r) => { resolveMe = r; })
    );
    await act(async () => {
      void auth().refreshSession();
      await auth().updateUsername("ash_k");
    });
    await act(async () => resolveMe(jsonResponse(200, ME_SIGNED_IN)));
    expect(screen.getByTestId("profile")).toHaveTextContent("ash_k");
  });

  it.each([
    ["signs out on 401 when the session has ended", { user: null, profile: null, hadSession: false }, "anonymous"],
    ["asks before it believes a 401", ME_SIGNED_IN, "authenticated"],
  ])("%s", async (_name, me, after) => {
    const auth = await renderAuth();
    route("/api/profile", () => jsonResponse(401, { error: "Unauthorized" }), me);
    let result: { error: string | null } | undefined;
    await act(async () => { result = await auth().updateUsername("ash_k"); });
    await flush();
    expect(result!.error).toBe("Your session has expired. Please sign in again.");
    expect(status()).toHaveTextContent(after);
    expect(auth().sessionNotice).toBe(after === "anonymous" ? "nothing_changed" : null);
  });
});

describe("an account that is gone", () => {
  beforeEach(() => fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN)));

  it("is announced after deleting it here, and the notice can be closed", async () => {
    const auth = await renderAuth();
    act(() => auth().accountDeleted());
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().signedOutHere).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("have been deleted");
    act(() => screen.getByRole("button", { name: "Close" }).click());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is announced when a session check finds out", async () => {
    const auth = await renderAuth();
    route("/api/auth/me", () => jsonResponse(200, { user: null, profile: null, accountGone: true }));
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().signedOutHere).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("have been deleted");
  });

  it("is not said to the next person, who signed in in another tab", async () => {
    const auth = await renderAuth();
    act(() => auth().accountDeleted());
    route("/api/auth/me", () => jsonResponse(200, { user: { id: "u2", email: "misty@example.com" }, profile: null }));
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("authenticated");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is not said next to a new registration", async () => {
    const auth = await renderAuth();
    act(() => auth().accountDeleted());
    route("/api/auth/me", () => jsonResponse(200, { user: null, profile: null }));
    route("/api/auth/sign-up", () => jsonResponse(400, { error: "Refused" }));
    await act(async () => { await auth().signUp("misty@example.com", "pw", "misty"); });
    expect(screen.getByRole("status")).toHaveTextContent("have been deleted");
    route("/api/auth/sign-up", () => jsonResponse(200, { ok: true }));
    await act(async () => { await auth().signUp("misty@example.com", "pw", "misty"); });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("which account a request is for", () => {
  it("names the account on screen, and shows the new one after a refusal", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const other = { user: { id: "u2", email: "misty@example.com" }, profile: null };
    route("/api/profile", () => jsonResponse(409, { error: "other account", code: "accountChanged" }), other);
    let result: { error: string | null } | undefined;
    await act(async () => { result = await auth().updateUsername("ash_k"); });
    await flush();
    const headers = lastCallTo("/api/profile")[1].headers as Record<string, string>;
    expect(headers["x-pokefin-account"]).toBe("u1");
    expect(result!.error).toBe("other account");
    expect(screen.getByTestId("user")).toHaveTextContent("misty@example.com");
    // Outside the page, which starts afresh for the other account.
    expect(screen.getByRole("alert")).toHaveTextContent("You signed in to another account in this browser");
  });
});

describe("while no check has succeeded", () => {
  it("tries again with growing delays until one does", async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementation(async () => jsonResponse(503, { error: "x" }));
      render(<AuthProvider><TestConsumer /></AuthProvider>);
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(meCalls()).toBe(1);
      await act(async () => { await jest.advanceTimersByTimeAsync(UNKNOWN_RETRY_DELAYS_MS[0]); });
      expect(meCalls()).toBe(2);
      expect(status()).toHaveTextContent("unknown");
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      await act(async () => { await jest.advanceTimersByTimeAsync(UNKNOWN_RETRY_DELAYS_MS[1]); });
      expect(status()).toHaveTextContent("authenticated");
      await act(async () => { await jest.advanceTimersByTimeAsync(600_000); });
      expect(meCalls()).toBe(3);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("while the profile cannot be read", () => {
  const NO_PROFILE = { user: ME_SIGNED_IN.user, profile: null, profileError: true };

  it.each([
    ["the profile query fails", () => jsonResponse(200, NO_PROFILE)],
    ["the check after signing in fails", () => jsonResponse(503, { error: "x" })],
  ])("stays signed in, says so and tries again when %s", async (_name, answer) => {
    jest.useFakeTimers();
    try {
      let auth!: Auth;
      const passes = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      render(<AuthProvider><TestConsumer onRender={(a) => { auth = a; }} /></AuthProvider>);
      await passes(0);
      expect(auth.profileUnavailable).toBe(false);
      fetchMock.mockImplementation(async (url: string) =>
        url === "/api/auth/sign-in" ? jsonResponse(200, { user: ME_SIGNED_IN.user }) : answer()
      );
      await act(async () => { await auth.signIn("ash@example.com", "pw"); });
      await passes(0);
      expect(meCalls()).toBe(2);
      expect(status()).toHaveTextContent("authenticated");
      expect(auth.profileUnavailable).toBe(true);
      await passes(UNKNOWN_RETRY_DELAYS_MS[0]);
      expect(meCalls()).toBe(3);
      // The delays grow: a slow database is not helped by more questions.
      await passes(UNKNOWN_RETRY_DELAYS_MS[0]);
      expect(meCalls()).toBe(3);

      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      await passes(UNKNOWN_RETRY_DELAYS_MS[1]);
      expect(screen.getByTestId("profile")).toHaveTextContent("ash");
      expect(auth.profileUnavailable).toBe(false);
      await passes(600_000);
      expect(meCalls()).toBe(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it("asks no more when the account simply has none", async () => {
    jest.useFakeTimers();
    try {
      let auth!: Auth;
      fetchMock.mockImplementation(async () => jsonResponse(200, { user: ME_SIGNED_IN.user, profile: null }));
      render(<AuthProvider><TestConsumer onRender={(a) => { auth = a; }} /></AuthProvider>);
      await act(async () => { await jest.advanceTimersByTimeAsync(600_000); });
      expect(meCalls()).toBe(1);
      expect(auth.profileUnavailable).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("other tabs", () => {
  class FakeChannel {
    static open: FakeChannel[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    postMessage = jest.fn();
    close = () => { FakeChannel.open = FakeChannel.open.filter((c) => c !== this); };
    constructor() { FakeChannel.open.push(this); }
  }
  const saved = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  beforeEach(() => { (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeChannel; });
  afterEach(() => { (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = saved; });

  it("are told who is signed in, and only listened to when they disagree", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const [channel] = FakeChannel.open;
    expect(channel.postMessage).toHaveBeenLastCalledWith("u1");
    act(() => channel.onmessage!({ data: "u1" }));
    expect(meCalls()).toBe(1);

    fetchMock.mockImplementation(async () => jsonResponse(200, { user: null, profile: null, hadSession: false }));
    act(() => channel.onmessage!({ data: null }));
    await flush();
    expect(meCalls()).toBe(2);
    expect(status()).toHaveTextContent("anonymous");
    // The session ended, and the other tab noticed first, which took the cookie away.
    expect(auth().signedOutHere).toBe(false);
    expect(auth().sessionNotice).toBe("session_ended");
    expect(channel.postMessage).toHaveBeenLastCalledWith(null);
  });

  it("say when the visitor signed out, which needs no explanation, and pass that on", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const [channel] = FakeChannel.open;
    fetchMock.mockImplementation(async () => jsonResponse(200, { user: null, profile: null }));
    act(() => {
      channel.onmessage!({ data: "signed-out" });
      channel.onmessage!({ data: null }); // from a tab that knows no more
    });
    await flush();
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().signedOutHere).toBe(false);
    expect(auth().sessionNotice).toBeNull();
    expect(channel.postMessage).toHaveBeenLastCalledWith("signed-out");
  });

  it("hear about a sign-out here", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    route("/api/auth/sign-out", () => jsonResponse(200, { ok: true }));
    await act(async () => { await auth().signOut(); });
    expect(FakeChannel.open[0].postMessage).toHaveBeenLastCalledWith("signed-out");
  });

  // A dozen tabs that open or follow a sign-in together report one after the
  // other. Restarting on each report used up the limit of requests a minute.
  it("cost one check here, however many of them report the same", async () => {
    let answer!: (res: ReturnType<typeof jsonResponse>) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    render(<AuthProvider><TestConsumer /></AuthProvider>);
    const channel = FakeChannel.open.at(-1)!;
    act(() => { for (let i = 0; i < 11; i++) channel.onmessage!({ data: "u1" }); });
    await act(async () => answer(jsonResponse(200, ME_SIGNED_IN)));
    expect(meCalls()).toBe(1);
    expect(status()).toHaveTextContent("authenticated");
  });

  it("make an answer that is older than their report count for nothing", async () => {
    const answers: Array<(res: ReturnType<typeof jsonResponse>) => void> = [];
    fetchMock.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    render(<AuthProvider><TestConsumer /></AuthProvider>);
    const channel = FakeChannel.open.at(-1)!;
    act(() => channel.onmessage!({ data: null })); // signed out over there meanwhile
    await act(async () => answers[0](jsonResponse(200, ME_SIGNED_IN)));
    expect(status()).toHaveTextContent("unknown");
    expect(channel.postMessage).not.toHaveBeenCalled();
    expect(meCalls()).toBe(2);
    // The second answer counts, whatever it says.
    await act(async () => answers[1](jsonResponse(200, { user: null, profile: null })));
    expect(status()).toHaveTextContent("anonymous");
    expect(meCalls()).toBe(2);
  });

  // Or this tab would go on showing an account that is signed out by now.
  it.each([
    ["while a check is on its way", true],
    ["when no check is running", false],
  ])("are not forgotten when the check fails that would look into it (%s)", async (_name, busy) => {
    jest.useFakeTimers();
    try {
      const passes = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      const focusLater = async () => {
        await passes(60_000);
        await act(async () => { window.dispatchEvent(new Event("focus")); });
      };
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      render(<AuthProvider><TestConsumer /></AuthProvider>);
      await passes(0);
      const channel = FakeChannel.open.at(-1)!;
      const answers: Array<(res: ReturnType<typeof jsonResponse>) => void> = [];
      fetchMock.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
      if (busy) await focusLater();
      expect(answers).toHaveLength(busy ? 1 : 0);
      act(() => channel.onmessage!({ data: null }));
      expect(answers).toHaveLength(1);
      await act(async () => answers[0](jsonResponse(429, { error: "Too many requests" })));
      expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");

      await passes(UNKNOWN_RETRY_DELAYS_MS[0]);
      expect(answers).toHaveLength(2);
      await act(async () => answers[1](jsonResponse(503, { error: "Session check unavailable" })));
      await passes(UNKNOWN_RETRY_DELAYS_MS[1]);
      expect(answers).toHaveLength(3);
      await act(async () => answers[2](jsonResponse(200, { user: null, profile: null })));
      expect(status()).toHaveTextContent("anonymous");

      // Looked into: a later failure is not retried any more.
      await focusLater();
      await act(async () => answers[3](jsonResponse(503, { error: "Session check unavailable" })));
      await passes(120_000);
      expect(answers).toHaveLength(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it("are looked into after a saved name dropped the check that would have", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const channel = FakeChannel.open.at(-1)!;
    let save!: (res: ReturnType<typeof jsonResponse>) => void;
    fetchMock.mockImplementation((url: string) =>
      url === "/api/profile" ? new Promise((resolve) => { save = resolve; }) : new Promise(() => {})
    );
    let saving!: Promise<unknown>;
    act(() => { saving = auth().updateUsername("ash_k"); });
    act(() => channel.onmessage!({ data: null }));
    expect(meCalls()).toBe(2);
    fetchMock.mockImplementation(async () => jsonResponse(200, { user: null, profile: null }));
    await act(async () => {
      save(jsonResponse(200, { profile: { ...ME_SIGNED_IN.profile, username: "ash_k" } }));
      await saving;
    });
    await flush();
    expect(status()).toHaveTextContent("anonymous");
  });
});

describe("a request that is never answered", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  // Like the browser's fetch: silent until somebody gives up on it.
  const stalled = (_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
    });
  const wait = (ms: number) =>
    act(async () => {
      now += ms;
      await jest.advanceTimersByTimeAsync(ms);
    });
  const fire = (target: EventTarget, name: string) =>
    act(async () => {
      target.dispatchEvent(new Event(name));
      await jest.advanceTimersByTimeAsync(0);
    });
  const loading = () => screen.getByTestId("loading");

  async function start(first: (...args: [string, RequestInit?]) => unknown) {
    let auth!: Auth;
    fetchMock.mockImplementation(first);
    render(<AuthProvider><TestConsumer onRender={(a) => { auth = a; }} /></AuthProvider>);
    await wait(0);
    return () => auth;
  }
  const signedIn = async () => jsonResponse(200, ME_SIGNED_IN);

  it("ends as a check that failed, which repeats by itself", async () => {
    await start(stalled);
    await wait(SESSION_CHECK_LIMIT_MS - 1);
    expect(loading()).toHaveTextContent("true");
    await wait(1);
    expect(loading()).toHaveTextContent("false");
    expect(status()).toHaveTextContent("unknown");
    fetchMock.mockImplementation(signedIn);
    await wait(UNKNOWN_RETRY_DELAYS_MS[0]);
    expect(status()).toHaveTextContent("authenticated");
  });

  it("also ends when only the body of the answer is missing", async () => {
    await start(async (url, init) => ({ ok: true, status: 200, json: () => stalled(url, init) }));
    await wait(SESSION_CHECK_LIMIT_MS);
    expect(loading()).toHaveTextContent("false");
    expect(status()).toHaveTextContent("unknown");
  });

  it.each([
    ["the connection is back", () => window, "online"],
    ["the window gets the focus", () => window, "focus"],
    ["the visitor returns from another app", () => document, "visibilitychange"],
  ])("is replaced when %s", async (_label, target, name) => {
    const auth = await start(stalled);
    let answered: boolean | undefined;
    void auth().refreshSession().then((value) => { answered = value; });
    fetchMock.mockImplementation(signedIn);

    // One that was sent a moment ago may well be answered.
    await wait(FAILED_RETRY_MIN_INTERVAL_MS - 1);
    await fire(target(), name);
    expect(meCalls()).toBe(1);

    await wait(1);
    await fire(target(), name);
    expect(meCalls()).toBe(2);
    expect(status()).toHaveTextContent("authenticated");
    expect(loading()).toHaveTextContent("false");
    // Whoever waited for the first one gets the answer to the second.
    expect(answered).toBe(true);
    await wait(SESSION_CHECK_LIMIT_MS);
    expect(meCalls()).toBe(2);
  });

  it("does not keep the sign-in form waiting", async () => {
    const auth = await start(async () => jsonResponse(200, { user: null, profile: null }));
    fetchMock.mockImplementation(stalled);
    let error: { message: string; status?: number } | null | undefined;
    void auth().signIn("ash@example.com", "pw", "t").then((result) => { error = result.error; });
    await wait(ACCOUNT_REQUEST_LIMIT_MS - 1);
    expect(error).toBeUndefined();
    await wait(1);
    expect(error).toMatchObject({ message: NETWORK_ERROR_MESSAGE, status: 0 });
  });

  it("may have changed the password", async () => {
    const auth = await start(signedIn);
    fetchMock.mockImplementation(stalled);
    let error: { message: string } | null | undefined;
    void auth().updatePassword("new", "old", "t").then((result) => { error = result.error; });
    await wait(ACCOUNT_REQUEST_LIMIT_MS);
    expect(error).toMatchObject({ message: PASSWORD_ANSWER_LOST });
  });

  it("does not keep a new username waiting", async () => {
    const auth = await start(signedIn);
    fetchMock.mockImplementation(stalled);
    let result: { error: string | null } | undefined;
    void auth().updateUsername("ash_k").then((value) => { result = value; });
    await wait(ACCOUNT_REQUEST_LIMIT_MS);
    expect(result).toEqual({ error: NETWORK_ERROR_MESSAGE });
  });

  it("shows that signing out takes a while, and then that it did not work", async () => {
    const auth = await start(signedIn);
    fetchMock.mockImplementation(stalled);
    void auth().signOut();
    await wait(SIGNING_OUT_NOTICE_AFTER_MS - 1);
    expect(screen.queryByRole("status")).toBeNull();
    await wait(1);
    expect(screen.getByRole("status")).toHaveTextContent("Signing you out");
    await wait(ACCOUNT_REQUEST_LIMIT_MS - SIGNING_OUT_NOTICE_AFTER_MS);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't sign you out");
    expect(status()).toHaveTextContent("authenticated");
  });
});

describe("an address that was just confirmed", () => {
  it("is announced on the page where the visitor lands", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ...ME_SIGNED_IN, emailConfirmed: true }));
    await renderAuth();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your email address is confirmed, and you are signed in."
    );
    expect(screen.getByRole("status")).not.toHaveTextContent("username");
  });

  it("comes with a word about the username that somebody else has by now", async () => {
    const profile = { ...ME_SIGNED_IN.profile, username: null };
    fetchMock.mockImplementation(async () => jsonResponse(200, { ...ME_SIGNED_IN, profile, emailConfirmed: true }));
    await renderAuth();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your email address is confirmed, and you are signed in. You have no username yet: choose one in Account Settings."
    );
  });
});

describe("a notice that says the visitor is signed in", () => {
  const OTHER = { user: { id: "u2", email: "misty@example.com" }, profile: null };
  const showConfirmed = async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ...ME_SIGNED_IN, emailConfirmed: true }));
    const auth = await renderAuth();
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    return { auth, notice: () => screen.queryByText(/confirmed, and you are signed in/) };
  };
  const showSignOutFailed = async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    route("/api/auth/sign-out", () => Promise.reject(new TypeError("Failed to fetch")));
    await act(async () => { await auth().signOut(); });
    return { auth, notice: () => screen.queryByText(/you are still signed in/) };
  };
  const cases = [
    ["confirmed address", showConfirmed],
    ["failed sign-out", showSignOutFailed],
  ] as const;

  it.each(cases)("stays while that is true, and goes when the session has ended (%s)", async (_label, show) => {
    const { auth, notice } = await show();
    await act(async () => { await auth().refreshSession(); });
    expect(notice()).toBeInTheDocument();
    fetchMock.mockImplementation(async () => jsonResponse(503, { error: "Session check unavailable" }));
    await act(async () => { await auth().refreshSession(); });
    expect(notice()).toBeInTheDocument();
    fetchMock.mockImplementation(async () => jsonResponse(200, { user: null, profile: null }));
    await act(async () => { await auth().refreshSession(); });
    expect(status()).toHaveTextContent("anonymous");
    expect(notice()).toBeNull();
  });

  it.each(cases)("goes when another account is signed in (%s)", async (_label, show) => {
    const { auth, notice } = await show();
    fetchMock.mockImplementation(async () => jsonResponse(200, OTHER));
    await act(async () => { await auth().refreshSession(); });
    expect(screen.getByTestId("user")).toHaveTextContent("misty@example.com");
    expect(notice()).toBeNull();
  });

  it.each([
    ["with its profile", {}],
    ["without its profile", { profileError: true }],
  ])("is shown for the account that has just replaced another one (%s)", async (_label, extra) => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    fetchMock.mockImplementation(async () => jsonResponse(200, { ...OTHER, ...extra, emailConfirmed: true }));
    await act(async () => { await auth().refreshSession(); });
    expect(screen.getByTestId("user")).toHaveTextContent("misty@example.com");
    expect(screen.getByRole("status")).toHaveTextContent("confirmed, and you are signed in");
  });
});

describe("context surface", () => {
  it("exposes session state but never the raw session", async () => {
    const auth = await renderAuth();
    for (const key of ["user", "profile", "loading", "sessionStatus"]) expect(auth()).toHaveProperty(key);
    for (const key of ["refreshSession", "updateUsername", "signUp", "signIn", "signOut", "resetPassword", "updatePassword"] as const) {
      expect(typeof auth()[key]).toBe("function");
    }
    expect(auth()).not.toHaveProperty("session");
  });

  it("throws if used outside an AuthProvider", () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<TestConsumer />)).toThrow("useAuth must be used within an AuthProvider");
  });
});

// Safari shows a page as it was when Back leads to it, without loading it.
describe("a page that comes back from the browser's memory", () => {
  beforeEach(() => openPath("/portfolio"));
  const isHidden = () => document.documentElement.getAttribute("data-unconfirmed") === "page";
  const cover = () => screen.queryByRole("dialog");
  const fire = (name: "pagehide" | "pageshow", persisted = true) =>
    act(async () => { window.dispatchEvent(Object.assign(new Event(name), { persisted })); });
  /** Leaves the page with an account on it, and comes back within the 30 s of the last check. */
  async function comeBack() {
    let answer!: (res: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await fire("pagehide");
    expect(isHidden()).toBe(true);
    now += 5_000;
    await fire("pageshow");
    expect(meCalls()).toBe(2);
    expect(isHidden()).toBe(true);
    return (res: unknown) => act(async () => answer(res));
  }

  it("asks at once, and shows no account until it has the answer", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await renderAndSettle();
    await (await comeBack())(jsonResponse(200, ME_SIGNED_IN));
    expect(isHidden()).toBe(false);
    expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");
  });

  it("does not show whoever signed out meanwhile, and does not call it an ended session", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    await (await comeBack())(jsonResponse(200, { user: null, profile: null, hadSession: false }));
    expect(isHidden()).toBe(false);
    expect(status()).toHaveTextContent("anonymous");
    expect(auth().sessionNotice).toBeNull();
  });

  it("does say so when the session ended by itself", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    await (await comeBack())(jsonResponse(200, { user: null, profile: null, hadSession: true }));
    expect(auth().sessionNotice).toBe("session_ended");
  });

  /** The first check after the return is lost. */
  async function comeBackWithoutAnswer(run: (auth: () => Auth) => Promise<void>) {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const auth = await renderAuth();
    const answer = await comeBack();
    jest.useFakeTimers();
    try {
      await answer(jsonResponse(503, {}));
      expect(isHidden()).toBe(true);
      expect(cover()).toHaveTextContent("We couldn't confirm that you're signed in.");
      // The page behind the cover keeps what was typed: it is not told of anything.
      expect(status()).toHaveTextContent("authenticated");
      expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");
      await run(auth);
    } finally {
      jest.useRealTimers();
    }
  }
  const nextTry = () =>
    act(async () => { await jest.advanceTimersByTimeAsync(UNKNOWN_RETRY_DELAYS_MS[0]); });

  it("stays covered while there is no answer, keeps asking, and is as it was for the same account", () =>
    comeBackWithoutAnswer(async () => {
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      await nextTry();
      expect(isHidden()).toBe(false);
      expect(cover()).toBeNull();
      expect(screen.getByTestId("user")).toHaveTextContent("ash@example.com");
    }));

  it("waits quietly once more when the visitor leaves and comes back again", () =>
    comeBackWithoutAnswer(async () => {
      fetchMock.mockImplementation(() => new Promise(() => {}));
      await fire("pagehide");
      await fire("pageshow");
      expect(isHidden()).toBe(true);
      expect(cover()).not.toHaveTextContent("We couldn't confirm");
    }));

  it("asks again when the visitor says so", () =>
    comeBackWithoutAnswer(async () => {
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      await act(async () => screen.getByRole("button", { name: "Try again" }).click());
      expect(isHidden()).toBe(false);
    }));

  it.each([
    ["nobody", { user: null, profile: null, hadSession: false }, "no-user"],
    ["another account", { user: { id: "u2", email: "misty@example.com" }, profile: null }, "misty@example.com"],
  ])("shows %s when a later answer says so", (_who, body, shown) =>
    comeBackWithoutAnswer(async (auth) => {
      fetchMock.mockImplementation(async () => jsonResponse(200, body));
      await nextTry();
      expect(isHidden()).toBe(false);
      expect(screen.getByTestId("user")).toHaveTextContent(shown);
      expect(auth().sessionNotice).toBeNull();
    }));

  it("is not opened by an answer from before it was left", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await renderAndSettle();
    let answer!: (res: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    await fire("pagehide");
    await act(async () => answer(jsonResponse(200, ME_SIGNED_IN)));
    expect(isHidden()).toBe(true);
    await fire("pageshow");
    expect(isHidden()).toBe(true);
    await act(async () => answer(jsonResponse(200, ME_SIGNED_IN)));
    expect(isHidden()).toBe(false);
  });

  const holdsBackTheHeader = () => document.documentElement.hasAttribute("data-unconfirmed");

  it.each([
    ["/prices", false, false],
    ["/product/3", false, false],
    ["/account", false, true],
    ["/auth/login", false, true],
    ["/compare", false, false],
    ["/compare", true, true],
    ["/box-calculator", false, false],
    ["/box-calculator", true, true],
  ])("%s (with somebody's file or recipe: %s) is covered: %s", async (path, isPersonal, isCovered) => {
    openPath(path);
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await renderAndSettle();
    const page = document.body.appendChild(document.createElement("main"));
    if (isPersonal) page.setAttribute("data-personal", "true");
    let answer!: (res: unknown) => void;
    fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    for (const event of ["pagehide", "pageshow"] as const) {
      await fire(event);
      expect(isHidden()).toBe(isCovered);
      expect(holdsBackTheHeader()).toBe(true);
    }
    expect(cover() !== null).toBe(isCovered);
    await act(async () => answer(jsonResponse(200, ME_SIGNED_IN)));
    expect(isHidden()).toBe(false);
    expect(holdsBackTheHeader()).toBe(false);
    page.remove();
  });

  it("covers the account's pages when the visitor goes there before there is an answer", async () => {
    openPath("/prices");
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    const tree = () => <AuthProvider><TestConsumer /></AuthProvider>;
    const { rerender } = render(tree());
    await flush();
    fetchMock.mockImplementation(async () => jsonResponse(503, {}));
    await fire("pagehide");
    await fire("pageshow");
    await flush();
    expect(isHidden()).toBe(false);
    expect(holdsBackTheHeader()).toBe(true);
    openPath("/portfolio");
    rerender(tree());
    expect(isHidden()).toBe(true);
    expect(cover()).toHaveTextContent("We couldn't confirm that you're signed in.");
  });

  describe("a tool that the visitor goes to before there is an answer", () => {
    afterEach(() => {
      resetSellerSessionForTests();
      window.localStorage.clear();
    });
    const upload = { fileName: "store.csv", rows: [], pictureRows: 0 };
    const keepRecipeOf = (ownerId: string | null) =>
      writeDraft({ id: "r1", form: { ...EMPTY_FORM, name: "Holiday box" }, ownerId, sharedCode: null });
    const noAnswer = () => fetchMock.mockImplementation(async () => jsonResponse(503, {}));

    async function openPrices() {
      openPath("/prices");
      fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
      const tree = () => <AuthProvider><TestConsumer /></AuthProvider>;
      const { rerender } = render(tree());
      await flush();
      noAnswer();
      return (path: string) => {
        openPath(path);
        rerender(tree());
      };
    }
    async function comeBackToPrices(whileAway = () => {}) {
      const goTo = await openPrices();
      await fire("pagehide");
      whileAway();
      await fire("pageshow");
      await flush();
      expect(isHidden()).toBe(false);
      return goTo;
    }

    it("is open when it holds nothing", async () => {
      const goTo = await comeBackToPrices();
      for (const tool of ["/compare", "/box-calculator"]) {
        goTo(tool);
        expect(isHidden()).toBe(false);
        expect(cover()).toBeNull();
        expect(holdsBackTheHeader()).toBe(true);
      }
    });

    it("is covered when it holds the file from before", async () => {
      updateSellerSession({ upload });
      const goTo = await comeBackToPrices();
      goTo("/box-calculator");
      expect(isHidden()).toBe(false);
      goTo("/compare");
      expect(isHidden()).toBe(true);
      expect(cover()).toHaveTextContent("We couldn't confirm that you're signed in.");
    });

    it.each([
      ["this account", "u1", true],
      ["another account, which it does not show", "u2", false],
      ["nobody, which it shows to everybody", null, false],
    ])("with a kept recipe of %s", async (_whose, ownerId, isCovered) => {
      keepRecipeOf(ownerId);
      const goTo = await comeBackToPrices();
      goTo("/compare");
      expect(isHidden()).toBe(false);
      goTo("/box-calculator");
      expect(isHidden()).toBe(isCovered);
    });

    it("is covered when another tab kept a recipe there meanwhile", async () => {
      const goTo = await comeBackToPrices(() => keepRecipeOf("u1"));
      goTo("/box-calculator");
      expect(isHidden()).toBe(true);
    });

    it("stays open with what the visitor adds after the return", async () => {
      const goTo = await comeBackToPrices();
      goTo("/compare");
      act(() => updateSellerSession({ upload }));
      expect(isHidden()).toBe(false);
      goTo("/prices");
      goTo("/compare");
      expect(isHidden()).toBe(false);
    });
  });

  it("does not wait for a check from before it was left", async () => {
    await renderAndSettle();
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("x", "AbortError"))))
    );
    await focusAfter(FOCUS_REFRESH_MIN_INTERVAL_MS + 1_000);
    expect(meCalls()).toBe(2);
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await fire("pageshow");
    await flush();
    expect(meCalls()).toBe(3);
    expect(status()).toHaveTextContent("authenticated");
  });

  it("is not hidden from a visitor without an account, nor when it is loaded anew", async () => {
    await renderAndSettle();
    await fire("pagehide");
    expect(isHidden()).toBe(false);
    await fire("pageshow", false);
    expect(meCalls()).toBe(1);
    fetchMock.mockImplementation(async () => jsonResponse(200, ME_SIGNED_IN));
    await fire("pageshow");
    await flush();
    expect(status()).toHaveTextContent("authenticated");
    await fire("pagehide", false);
    expect(isHidden()).toBe(false);
  });
});
