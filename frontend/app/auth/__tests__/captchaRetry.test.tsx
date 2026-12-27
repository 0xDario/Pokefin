/**
 * Turnstile tokens are single use. After a failed submit every auth form
 * must drop the spent token, reset the widget and stay disabled until a
 * new token arrives; otherwise the retry fails with captcha_failed
 * (timeout-or-duplicate) even when the details are now correct.
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockReset = jest.fn();
let mockSolve: (token: string) => void = () => {};
jest.mock("@marsidev/react-turnstile", () => {
  const ReactActual = jest.requireActual("react");
  return {
    Turnstile: ReactActual.forwardRef(function MockTurnstile(
      { onSuccess }: { onSuccess: (t: string) => void },
      ref: React.Ref<{ reset: () => void }>
    ) {
      mockSolve = onSuccess;
      ReactActual.useImperativeHandle(ref, () => ({ reset: mockReset }));
      return null;
    }),
  };
});

const failure = { error: { message: "nope" } };
const mockAuth = {
  signIn: jest.fn(async () => failure),
  signUp: jest.fn(async () => failure),
  resetPassword: jest.fn(async () => failure),
};
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import LoginPage from "../login/page";
import SignUpPage from "../signup/page";
import ForgotPasswordPage from "../forgot-password/page";

const PASSWORD = "Correct-horse-battery-1";
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => jest.clearAllMocks());

it("asks for a new captcha token when a mistyped address is corrected", async () => {
  mockAuth.signUp.mockResolvedValueOnce({ error: null } as never);
  render(<SignUpPage />);
  type("Username", "ash_ketchum");
  type("Email", "ahs@example.com");
  type("Password", PASSWORD);
  type("Confirm Password", PASSWORD);
  act(() => mockSolve("token-1"));
  fireEvent.click(screen.getByRole("button", { name: "Create Account" }));
  fireEvent.click(await screen.findByRole("button", { name: "Change it" }));
  expect(screen.getByRole("button", { name: "Create Account" })).toBeDisabled();
  act(() => mockSolve("token-2"));
  expect(screen.getByRole("button", { name: "Create Account" })).toBeEnabled();
});

it.each([
  ["login", LoginPage, "Sign In", mockAuth.signIn, () => { type("Email", "a@b.co"); type("Password", "x"); }],
  [
    "signup",
    SignUpPage,
    "Create Account",
    mockAuth.signUp,
    () => {
      type("Username", "ash_ketchum");
      type("Email", "a@b.co");
      type("Password", PASSWORD);
      type("Confirm Password", PASSWORD);
    },
  ],
  ["forgot-password", ForgotPasswordPage, "Send Reset Link", mockAuth.resetPassword, () => type("Email", "a@b.co")],
] as const)("%s needs a fresh captcha token after a failed submit", async (_name, Page, label, call, fill) => {
  render(<Page />);
  const button = () => screen.getByRole("button", { name: label });
  expect(button()).toBeDisabled();

  fill();
  act(() => mockSolve("token-1"));
  expect(button()).toBeEnabled();
  fireEvent.click(button());

  expect(await screen.findByRole("alert")).toHaveTextContent("nope");
  expect(mockReset).toHaveBeenCalledTimes(1);
  expect(button()).toBeDisabled();

  act(() => mockSolve("token-2"));
  fireEvent.click(button());
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  const tokens = (call as jest.Mock).mock.calls.map((args) => args.filter((arg: string) => arg.startsWith("token-")).join());
  expect(tokens).toEqual(["token-1", "token-2"]);
});
