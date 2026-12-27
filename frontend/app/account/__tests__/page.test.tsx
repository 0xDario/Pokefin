import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ACCOUNT_REQUEST_LIMIT_MS } from "../../lib/authLimits";
import { PASSWORD_HINT, USERNAME_FORMAT_MESSAGE, USERNAME_HINT } from "../../lib/validation";

const mockRouter = { replace: jest.fn() };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));

// Passes at once: issues a token as soon as the widget is on the page.
jest.mock("@marsidev/react-turnstile", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Turnstile: function MockTurnstile({ onSuccess }: { onSuccess: (token: string) => void }) {
      const ref = React.useRef(onSuccess);
      React.useEffect(() => ref.current("test-token"), []);
      return null;
    },
  };
});

const PROFILE = { id: "u1", username: "ash" as string | null, email: "ash@example.com" };
const makeAuth = () => ({
  sessionStatus: "authenticated" as "unknown" | "anonymous" | "authenticated",
  loading: false,
  user: { id: "u1", email: "ash@example.com" } as { id: string; email: string } | null,
  profile: PROFILE as typeof PROFILE | null,
  profileUnavailable: false,
  updateUsername: jest.fn().mockResolvedValue({ error: null }),
  refreshSession: jest.fn().mockResolvedValue(undefined),
  accountChanged: jest.fn(),
  sessionEnded: jest.fn(),
  updatePassword: jest.fn().mockResolvedValue({ error: null }),
  accountHeaders: () => ({ "x-pokefin-account": "u1" }),
  accountDeleted: jest.fn(),
});
let mockAuth = makeAuth();
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

jest.mock("../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import AccountPage from "../page";

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = makeAuth();
});

const field = () => screen.getByLabelText("Username") as HTMLInputElement;

async function submit(value: string) {
  fireEvent.change(field(), { target: { value } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update Username" }));
  });
}

it("keeps an unsaved edit when the profile object is replaced (F058)", () => {
  const { rerender } = render(<AccountPage />);
  expect(field()).toHaveValue("ash");
  fireEvent.change(field(), { target: { value: "ash_ketchum" } });
  mockAuth = { ...mockAuth, profile: { ...PROFILE } };
  rerender(<AccountPage />);
  expect(field()).toHaveValue("ash_ketchum");
});

it("fills the field when the profile arrives late", () => {
  mockAuth.profile = null;
  const { rerender } = render(<AccountPage />);
  expect(field()).toHaveValue("");
  mockAuth = { ...mockAuth, profile: PROFILE };
  rerender(<AccountPage />);
  expect(field()).toHaveValue("ash");
});

it("says that the username could not be loaded, instead of showing an empty field", async () => {
  mockAuth = { ...mockAuth, profile: null, profileUnavailable: true };
  const { rerender } = render(<AccountPage />);
  expect(screen.queryByLabelText("Username")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("We couldn't load your username.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  });
  expect(mockAuth.refreshSession).toHaveBeenCalledTimes(1);
  mockAuth = { ...mockAuth, profile: PROFILE, profileUnavailable: false };
  rerender(<AccountPage />);
  expect(field()).toHaveValue("ash");
});

it("reads the rules out with the fields they are for", () => {
  render(<AccountPage />);
  expect(field()).toHaveAccessibleDescription(USERNAME_HINT);
  expect(screen.getByLabelText("New Password")).toHaveAccessibleDescription(PASSWORD_HINT);
  expect(screen.getByLabelText("Current Password")).toHaveAccessibleDescription("");
});

it("saves the trimmed username", async () => {
  render(<AccountPage />);
  await submit("  ash_k ");
  expect(mockAuth.updateUsername).toHaveBeenCalledTimes(1);
  expect(mockAuth.updateUsername).toHaveBeenCalledWith("ash_k");
  expect(screen.getByText("Username updated.")).toBeInTheDocument();
});

it("answers when the username is already the saved one, and takes nothing back", async () => {
  render(<AccountPage />);
  await submit("ash ");
  expect(screen.getByRole("status")).toHaveTextContent("This is already your username.");
  expect(field()).toHaveValue("ash");
  expect(mockAuth.updateUsername).not.toHaveBeenCalled();
});

it("says why there is no username, once the profile is known", () => {
  const reason = "You have no username yet. If you chose one when you signed up, somebody else has it now.";
  mockAuth.profile = null;
  const { rerender } = render(<AccountPage />);
  expect(screen.queryByText(reason)).toBeNull();
  mockAuth = { ...mockAuth, profile: { ...PROFILE, username: null } };
  rerender(<AccountPage />);
  expect(screen.getByText(reason)).toBeInTheDocument();
  mockAuth = { ...mockAuth, profile: PROFILE };
  rerender(<AccountPage />);
  expect(screen.queryByText(reason)).toBeNull();
});

it("keeps what was typed while a save was running", async () => {
  let resolve!: (r: { error: null }) => void;
  mockAuth.updateUsername.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  render(<AccountPage />);
  await submit("ash_k");
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ash_ketchum" } });
  await act(async () => resolve({ error: null }));
  expect(screen.getByLabelText("Username")).toHaveValue("ash_ketchum");
});

it("shows the server's message", async () => {
  mockAuth.updateUsername.mockResolvedValue({ error: "Username is taken" });
  render(<AccountPage />);
  await submit("misty");
  expect(screen.getByRole("alert")).toHaveTextContent("Username is taken");
});

describe("the keyboard focus", () => {
  const press = async (name: string) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    await act(async () => fireEvent.click(button));
    return button;
  };

  it("returns to the button after the username is saved, and the message stays", async () => {
    render(<AccountPage />);
    fireEvent.change(field(), { target: { value: "ash_k" } });
    let finish!: (value: { error: null }) => void;
    mockAuth.updateUsername.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const button = await press("Update Username");
    // jsdom leaves the focus on a disabled button; browsers do not.
    button.blur();
    await act(async () => finish({ error: null }));
    expect(button).toHaveFocus();
    expect(screen.getByText("Username updated.")).toBeInTheDocument();
    fireEvent.change(field(), { target: { value: "ash_ke" } });
    expect(screen.queryByText("Username updated.")).toBeNull();
  });

  it("goes to the message after the password is changed", async () => {
    render(<AccountPage />);
    for (const [label, value] of [
      ["Current Password", "Old-password-12"],
      ["New Password", "Correct-horse-battery-1"],
      ["Confirm New Password", "Correct-horse-battery-1"],
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.focus(screen.getByLabelText("Current Password"));
    await press("Update Password");
    expect(screen.getByText(/^Password updated/)).toHaveFocus();
  });
});

it.each([
  ["is taken", { error: "Username is taken", refused: true }, true],
  ["could not be sent", { error: "x", refused: false }, false],
])("marks the username field when the name %s: %s", async (_label, answer, marked) => {
  render(<AccountPage />);
  mockAuth.updateUsername.mockResolvedValue(answer);
  await submit("misty");
  if (marked) {
    expect(field()).toBeInvalid();
    expect(field()).toHaveAccessibleDescription(`Username is taken ${USERNAME_HINT}`);
  } else {
    expect(field()).toBeValid();
  }
});

it.each([
  ["Current Password", "", "Correct-horse-battery-1", "Correct-horse-battery-1", undefined],
  ["New Password", "old", "short", "short", undefined],
  ["Confirm New Password", "old", "Correct-horse-battery-1", "Correct-horse-battery-2", undefined],
  ["Current Password", "old", "Correct-horse-battery-1", "Correct-horse-battery-1", "currentPasswordIncorrect"],
  ["New Password", "old", "Correct-horse-battery-1", "Correct-horse-battery-1", "samePassword"],
])("marks %s when that is the one to put right (%#)", async (label, current, next, again, code) => {
  render(<AccountPage />);
  if (code) mockAuth.updatePassword.mockResolvedValue({ error: { message: "x", code } });
  const labels = ["Current Password", "New Password", "Confirm New Password"];
  [current, next, again].forEach((value, i) =>
    fireEvent.change(screen.getByLabelText(labels[i]), { target: { value } })
  );
  fireEvent.focus(screen.getByLabelText("Current Password"));
  await act(async () => {
    fireEvent.submit(screen.getByRole("button", { name: "Update Password" }).closest("form")!);
  });
  for (const other of labels) {
    expect(screen.getByLabelText(other).getAttribute("aria-invalid")).toBe(other === label ? "true" : null);
  }
  const message = screen.getByRole("alert").textContent!;
  expect(screen.getByLabelText(label)).toHaveAccessibleDescription(
    label === "New Password" ? `${message} ${PASSWORD_HINT}` : message
  );
});

it("rejects a bad username without a request", async () => {
  render(<AccountPage />);
  await submit("ab");
  expect(screen.getByRole("alert")).toHaveTextContent(USERNAME_FORMAT_MESSAGE);
  expect(mockAuth.updateUsername).not.toHaveBeenCalled();
});

it("offers a retry, not a redirect, when the session check failed", async () => {
  mockAuth = { ...mockAuth, sessionStatus: "unknown", user: null, profile: null };
  render(<AccountPage />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled());
  expect(mockAuth.refreshSession).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

it("redirects when the server says there is no session", () => {
  mockAuth = { ...mockAuth, sessionStatus: "anonymous", user: null, profile: null };
  render(<AccountPage />);
  expect(mockRouter.replace).toHaveBeenCalledWith("/auth/login?next=%2Faccount");
});

it("does not present the display name as the login identifier", () => {
  render(<AccountPage />);
  expect(field()).toHaveAttribute("autocomplete", "nickname");
  expect(field()).toHaveAttribute("maxlength", "32");
});

it("sends the current password with a new one", async () => {
  render(<AccountPage />);
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("Current Password", "Old-password-12");
  type("New Password", "Correct-horse-battery-1");
  type("Confirm New Password", "Correct-horse-battery-1");
  // The captcha is not loaded for visitors who only look at the page.
  expect(screen.getByRole("button", { name: "Update Password" })).toBeDisabled();
  fireEvent.focus(screen.getByLabelText("Current Password"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
  });
  expect(mockAuth.updatePassword).toHaveBeenCalledWith(
    "Correct-horse-battery-1",
    "Old-password-12",
    "test-token"
  );
});

it("drops what was typed for one account when another one signs in", () => {
  const { rerender } = render(<AccountPage />);
  fireEvent.change(field(), { target: { value: "ash_ketchum" } });
  mockAuth = {
    ...mockAuth,
    user: { id: "u2", email: "misty@example.com" },
    profile: { id: "u2", username: "misty", email: "misty@example.com" },
  };
  rerender(<AccountPage />);
  expect(field()).toHaveValue("misty");
});

describe("export and deletion (WP15)", () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  const failure = (status: number, error: string) => ({
    ok: false,
    status,
    json: async () => ({ error }),
  });

  function openDeleteDialog() {
    render(<AccountPage />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    return screen.getByRole("dialog", { name: "Delete your account?" });
  }

  async function confirmDeletion() {
    const dialog = openDeleteDialog();
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    });
    return dialog;
  }

  async function exportData() {
    render(<AccountPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Export my data" }));
    });
  }

  it("deletes only after DELETE is typed, then says so", async () => {
    const confirmSpy = jest.spyOn(window, "confirm").mockImplementation(() => true);
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const dialog = openDeleteDialog();
    const confirm = within(dialog).getByRole("button", { name: "Delete account" });
    expect(confirm).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Type DELETE to confirm"), {
      target: { value: "DELETE" },
    });
    expect(confirm).toBeEnabled();
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/account/delete", {
      method: "DELETE",
      headers: { "x-pokefin-request": "1", "x-pokefin-account": "u1" },
      signal: expect.any(AbortSignal),
    });
    // The context shows the notice; useSessionGate then leads to the home page.
    expect(mockAuth.accountDeleted).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("keeps the dialog open with fixed text when the server fails", async () => {
    fetchMock.mockResolvedValue(failure(500, "Failed to delete account"));
    const dialog = await confirmDeletion();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "We couldn't delete your account. Please try again."
    );
    expect(dialog).toHaveAttribute("open");
    expect(within(dialog).getByRole("button", { name: "Delete account" })).toBeEnabled();
    expect(screen.queryByText(/Failed to delete account/)).toBeNull();
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("gives up on an export that is never answered", async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
          })
      );
      await exportData();
      expect(screen.getByRole("button", { name: "Preparing…" })).toBeDisabled();
      await act(async () => { await jest.advanceTimersByTimeAsync(ACCOUNT_REQUEST_LIMIT_MS); });
      expect(screen.getByRole("alert")).toHaveTextContent("We couldn't reach Pokéfin");
      expect(screen.getByRole("button", { name: "Export my data" })).toBeEnabled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not show the browser's own network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const dialog = await confirmDeletion();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "We couldn't reach Pokéfin. Check your connection and try again."
    );
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
  });

  const lost = () => Promise.reject(new TypeError("Failed to fetch"));
  const answers = (body: object) => ({ ok: true, status: 200, json: async () => body });
  const sent = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${url}`);

  it("asks whether the account is gone when only the answer was lost", async () => {
    fetchMock.mockImplementationOnce(lost).mockResolvedValueOnce(answers({ deleted: true }));
    await confirmDeletion();
    expect(mockAuth.accountDeleted).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(["DELETE /api/account/delete", "GET /api/account/deletion"]);
  });

  it("asks as well when our server got no clear answer from the database", async () => {
    fetchMock.mockResolvedValueOnce(failure(500, "x")).mockResolvedValueOnce(answers({ deleted: true }));
    await confirmDeletion();
    expect(mockAuth.accountDeleted).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(["DELETE /api/account/delete", "GET /api/account/deletion"]);
  });

  it("does not call that a failure for sure once the session is gone", async () => {
    fetchMock.mockResolvedValueOnce(failure(500, "x")).mockResolvedValueOnce(answers({ deleted: null }));
    const dialog = await confirmDeletion();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("We couldn't delete your account.");
    fetchMock.mockResolvedValueOnce(failure(401, "Unauthorized"));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("couldn't confirm that your account was deleted");
    expect(mockAuth.sessionEnded).not.toHaveBeenCalled();
  });

  // Another tab can sign in to another account at that very moment.
  it("never repeats a deletion by itself, and asks about the same account", async () => {
    fetchMock.mockImplementationOnce(() => {
      mockAuth.accountHeaders = () => ({ "x-pokefin-account": "u2" });
      return lost();
    });
    fetchMock.mockResolvedValueOnce(answers({ deleted: null }));
    const dialog = await confirmDeletion();
    expect(sent()).toEqual(["DELETE /api/account/delete", "GET /api/account/deletion"]);
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ "x-pokefin-account": "u1" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("couldn't reach Pokéfin");
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
  });

  it("finds out on the second try when the connection stayed away", async () => {
    fetchMock.mockImplementationOnce(lost).mockImplementationOnce(lost);
    const dialog = await confirmDeletion();
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(answers({ success: true }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    });
    expect(mockAuth.accountDeleted).toHaveBeenCalledTimes(1);
  });

  // The session can end before the deletion runs. Saying "deleted" then would
  // leave someone's data in place while they believe that it is gone.
  it("never says the account is gone just because the session is", async () => {
    fetchMock.mockImplementationOnce(lost).mockResolvedValueOnce(answers({ deleted: null }));
    const dialog = await confirmDeletion();
    fetchMock.mockResolvedValueOnce(failure(401, "Unauthorized"));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete account" }));
    });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("couldn't confirm that your account was deleted");
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
  });

  it("deletes nothing when another account signed in meanwhile, and shows that one", async () => {
    fetchMock.mockResolvedValue(failure(409, "x"));
    const dialog = await confirmDeletion();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("nothing was changed");
    // The context says it again: this page starts afresh for the other account.
    expect(mockAuth.accountChanged).toHaveBeenCalledTimes(1);
    expect(mockAuth.accountDeleted).not.toHaveBeenCalled();
  });

  it("says the session expired on a 401", async () => {
    fetchMock.mockResolvedValue(failure(401, "Unauthorized"));
    const dialog = await confirmDeletion();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Your session has expired. Please sign in again."
    );
    expect(mockAuth.sessionEnded).toHaveBeenCalledTimes(1);
  });

  it("forgets a failure and the typed text when the dialog is closed", async () => {
    fetchMock.mockResolvedValue(failure(500, "x"));
    const dialog = await confirmDeletion();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Type DELETE to confirm")).toHaveValue("");
  });

  it.each([
    [500, "Failed to export data", "We couldn't prepare your data export. Please try again."],
    [403, "Forbidden", "This request was blocked. Refresh the page and try again."],
  ])("maps a failed export (%i) to fixed text", async (status, body, message) => {
    fetchMock.mockResolvedValue(failure(status, body));
    await exportData();
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(body)).toBeNull();
  });
});
