/** What the sign-up and "forgot password" forms do for someone who cannot see them. */
import { act, fireEvent, render, screen } from "@testing-library/react";

const mockRouter = { replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
}));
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
const mockAuth = {
  sessionStatus: "anonymous",
  signUp: jest.fn(),
  resetPassword: jest.fn(),
  resendConfirmation: jest.fn(),
};
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

import { PASSWORD_HINT, USERNAME_HINT } from "../../lib/validation";
import { EMAIL_WAIT_MS } from "../useEmailWait";
import ForgotPasswordPage from "../forgot-password/page";
import SignUpPage from "../signup/page";

const GOOD = "Correct-horse-battery-1";
const LABELS = ["Username", "Email", "Password", "Confirm Password"];
/** The rules that are printed below a field. */
const HINTS: Record<string, string> = { Username: USERNAME_HINT, Password: PASSWORD_HINT };

async function signUp(values: string[]) {
  render(<SignUpPage />);
  LABELS.forEach((label, i) => fireEvent.change(screen.getByLabelText(label), { target: { value: values[i] } }));
  const button = screen.getByRole("button", { name: "Create Account" });
  button.focus();
  await act(async () => fireEvent.click(button));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.signUp.mockResolvedValue({ error: null });
  mockAuth.resetPassword.mockResolvedValue({ error: null });
});

it.each([
  ["Username", ["a!", "ash@example.com", GOOD, GOOD], undefined],
  ["Password", ["ash", "ash@example.com", "Longenoughpassword", "Longenoughpassword"], undefined],
  ["Confirm Password", ["ash", "ash@example.com", GOOD, `${GOOD}x`], undefined],
  ["Username", ["ash", "ash@example.com", GOOD, GOOD], "usernameTaken"],
  ["Username", ["ash", "ash@example.com", GOOD, GOOD], "usernameUnavailable"],
  ["Password", ["ash", "ash@example.com", GOOD, GOOD], "leakedPassword"],
  ["Email", ["ash", "ash@example.com", GOOD, GOOD], "invalidEmail"],
  [null, ["ash", "ash@example.com", GOOD, GOOD], "captchaFailed"],
])("sign-up ties the message to %s (%#)", async (wrong, values, code) => {
  if (code) mockAuth.signUp.mockResolvedValue({ error: { message: "Refused", code } });
  await signUp(values);
  const message = screen.getByRole("alert");
  expect(message).toHaveFocus();
  for (const label of LABELS) {
    const field = screen.getByLabelText(label);
    if (label === wrong) {
      expect(field).toBeInvalid();
      expect(field).toHaveAccessibleDescription([message.textContent, HINTS[label]].filter(Boolean).join(" "));
    } else {
      expect(field).not.toHaveAttribute("aria-invalid");
      expect(field).toHaveAccessibleDescription(HINTS[label] ?? "");
    }
  }
});

it("puts the focus on the heading that takes the place of the sign-up form", async () => {
  await signUp(["ash", "ash@example.com", GOOD, GOOD]);
  expect(screen.getByRole("heading", { name: "Check your email" })).toHaveFocus();
});

it("lets a mistyped address be corrected, with everything else as it was", async () => {
  await signUp(["ash", "ahs@example.com", GOOD, GOOD]);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Change it" })));
  const email = screen.getByLabelText("Email");
  expect(email).toHaveFocus();
  expect(LABELS.map((label) => (screen.getByLabelText(label) as HTMLInputElement).value)).toEqual([
    "ash", "ahs@example.com", GOOD, GOOD,
  ]);
  fireEvent.change(email, { target: { value: "ash@example.com" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Account" })));
  expect(mockAuth.signUp).toHaveBeenLastCalledWith("ash@example.com", GOOD, "ash", "test-token", "/");
  expect(screen.getByRole("heading", { name: "Check your email" })).toHaveFocus();
});

it("moves the focus along between the reset form and its result", async () => {
  jest.useFakeTimers();
  try {
    render(<ForgotPasswordPage />);
    expect(document.body).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ash@example.com" } });
    const button = screen.getByRole("button", { name: "Send Reset Link" });
    button.focus();
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole("heading", { name: "Check your email" })).toHaveFocus();

    act(() => { jest.advanceTimersByTime(EMAIL_WAIT_MS); });
    const again = screen.getByRole("button", { name: "Ask again" });
    again.focus();
    fireEvent.click(again);
    expect(screen.getByLabelText("Email")).toHaveFocus();
    expect(screen.getByLabelText("Email")).toHaveValue("ash@example.com");
  } finally {
    jest.useRealTimers();
  }
});
