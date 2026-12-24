import { render, screen } from "@testing-library/react";

const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
let mockAuth: object;
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

import ResetPasswordForm from "../ResetPasswordForm";

const signedInAs = (id: string | null) => ({
  user: id && { id, email: `${id}@example.com` },
  loading: false,
  sessionStatus: id ? "authenticated" : "anonymous",
});
const title = () => screen.queryByRole("heading", { level: 1 })?.textContent;

beforeEach(() => mockReplace.mockReset());

it("shows the form, and for which account, after a reset link", () => {
  mockAuth = signedInAs("u1");
  render(<ResetPasswordForm recoveryUserId="u1" linkFailure={null} />);
  expect(title()).toBe("Set new password");
  expect(screen.getByText("u1@example.com")).toBeInTheDocument();
});

it.each([null, "u2"])("sends an ordinary session to the account page (link for %s)", (linkFor) => {
  mockAuth = signedInAs("u1");
  render(<ResetPasswordForm recoveryUserId={linkFor} linkFailure={null} />);
  expect(screen.queryByLabelText("New Password")).toBeNull();
  expect(mockReplace).toHaveBeenCalledWith("/account");
});

it.each([
  ["invalid", "Link invalid or expired"],
  ["other_browser", "This link needs the browser that asked for it"],
  ["unavailable", "We couldn't open your link"],
] as const)("explains a link that failed (%s), whoever is signed in", (failure, heading) => {
  mockAuth = signedInAs("u1");
  render(<ResetPasswordForm recoveryUserId="u1" linkFailure={failure} />);
  expect(title()).toBe(heading);
  expect(screen.getByRole("link", { name: "Request New Link" })).toHaveAttribute("href", "/auth/forgot-password");
  expect(mockReplace).not.toHaveBeenCalled();
});

it("offers a new link to a visitor without a session", () => {
  mockAuth = signedInAs(null);
  render(<ResetPasswordForm recoveryUserId={null} linkFailure={null} />);
  expect(title()).toBe("Link invalid or expired");
});
