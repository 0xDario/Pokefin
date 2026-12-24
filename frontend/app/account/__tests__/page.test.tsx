import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { USERNAME_FORMAT_MESSAGE } from "../../lib/validation";

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));

const PROFILE = { id: "u1", username: "ash", email: "ash@example.com" };
const makeAuth = () => ({
  sessionStatus: "authenticated" as "unknown" | "anonymous" | "authenticated",
  loading: false,
  user: { id: "u1", email: "ash@example.com" } as { id: string; email: string } | null,
  profile: PROFILE as typeof PROFILE | null,
  updateUsername: jest.fn().mockResolvedValue({ error: null }),
  refreshSession: jest.fn().mockResolvedValue(undefined),
  updatePassword: jest.fn().mockResolvedValue({ error: null }),
  signOut: jest.fn(),
});
let mockAuth = makeAuth();
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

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

it("saves the trimmed username", async () => {
  render(<AccountPage />);
  await submit("  ash_k ");
  expect(mockAuth.updateUsername).toHaveBeenCalledTimes(1);
  expect(mockAuth.updateUsername).toHaveBeenCalledWith("ash_k");
  expect(screen.getByText("Username updated successfully!")).toBeInTheDocument();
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
  expect(mockPush).not.toHaveBeenCalled();
});

it("redirects when the server says there is no session", () => {
  mockAuth = { ...mockAuth, sessionStatus: "anonymous", user: null, profile: null };
  render(<AccountPage />);
  expect(mockPush).toHaveBeenCalledWith("/auth/login?next=%2Faccount");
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
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
  });
  expect(mockAuth.updatePassword).toHaveBeenCalledWith("Correct-horse-battery-1", "Old-password-12");
});
