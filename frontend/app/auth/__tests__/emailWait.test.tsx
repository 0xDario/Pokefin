import { act, fireEvent, render, screen } from "@testing-library/react";

const mockAuth = {
  resetPassword: jest.fn(async () => ({ error: null })),
  resendConfirmation: jest.fn(async () => ({ error: null as { message: string } | null })),
};
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("../CaptchaCheck", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return function MockCaptcha({ onToken }: { onToken: (token: string) => void }) {
    React.useEffect(() => { onToken("token"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
  };
});

import ForgotPasswordPage from "../forgot-password/page";
import ResendConfirmation from "../ResendConfirmation";

const passes = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

// The auth service sends one email a minute to an address, and we may not say
// when it sends none. So nothing here promises one, and the buttons rest.
it("lets a reset link be asked for again after a minute", async () => {
  render(<ForgotPasswordPage />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ash@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Send Reset Link" }));
  await passes(0);
  expect(screen.getByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(screen.getByText(/at most one email a minute/)).toBeVisible();
  // Right after a link was used, the newest one is no use and none is sent.
  expect(screen.getByText(/If you already used it, wait a minute and ask again/)).toBeVisible();
  expect(screen.getByRole("button", { name: "You can ask again in a minute" })).toBeDisabled();
  await passes(59_000);
  expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  await passes(1_000);
  fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
  expect(screen.getByLabelText("Email")).toHaveValue("ash@example.com");
});

it("offers the confirmation link again after a minute", async () => {
  render(<ResendConfirmation email="ash@example.com" label="Send the link again" />);
  const press = () => fireEvent.click(screen.getByRole("button", { name: "Send the link again" }));
  press();
  await passes(0);
  expect(screen.getByRole("status")).toHaveTextContent("use the newest link we sent. We send at most one a minute");
  expect(screen.queryByRole("button")).toBeNull();
  await passes(60_000);
  press();
  await passes(0);
  expect(mockAuth.resendConfirmation).toHaveBeenCalledTimes(2);
});

it("does not make anyone wait after a failure", async () => {
  mockAuth.resendConfirmation.mockResolvedValueOnce({ error: { message: "Too many attempts." } });
  render(<ResendConfirmation email="ash@example.com" label="Send the link again" />);
  fireEvent.click(screen.getByRole("button", { name: "Send the link again" }));
  await passes(0);
  expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts.");
  expect(screen.getByRole("button", { name: "Send the link again" })).toBeEnabled();
});
