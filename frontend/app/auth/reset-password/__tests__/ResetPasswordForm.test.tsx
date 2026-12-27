import { act, fireEvent, render, screen } from "@testing-library/react";

const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
let mockAuth: object;
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

import { PASSWORD_HINT } from "../../../lib/validation";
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
  expect(screen.getByLabelText("New Password")).toHaveAccessibleDescription(PASSWORD_HINT);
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

it("offers no other link for an account that is suspended", () => {
  mockAuth = signedInAs(null);
  render(<ResetPasswordForm recoveryUserId={null} linkFailure="suspended" />);
  expect(title()).toBe("This account is suspended");
  expect(screen.queryByRole("link", { name: "Request New Link" })).toBeNull();
  expect(screen.getByRole("link", { name: "Contact Us" })).toHaveAttribute("href", "/privacy#contact");
});

it("offers a new link to a visitor without a session", () => {
  mockAuth = signedInAs(null);
  render(<ResetPasswordForm recoveryUserId={null} linkFailure={null} />);
  expect(title()).toBe("Link invalid or expired");
});

describe("sending a new password", () => {
  const send = async (id: string, error: object | null) => {
    mockAuth = { ...signedInAs(id), updatePassword: jest.fn().mockResolvedValue({ error }) };
    const view = render(<ResetPasswordForm recoveryUserId={id} linkFailure={null} />);
    for (const label of ["New Password", "Confirm New Password"]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: "Different-horse-battery-2" } });
    }
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
    });
    return view;
  };

  it.each([
    ["saved", null, "Password updated"],
    // Used up in another tab, or opened over an hour ago.
    ["spent", { code: "currentPasswordRequired", message: "x" }, "This link no longer works"],
  ])("does not bring the form back once the link is %s", async (id, error, heading) => {
    const { unmount } = await send(id, error);
    expect(title()).toBe(heading);
    expect(mockReplace).not.toHaveBeenCalled();
    // Leaving and pressing Back mounts the page again as the server first sent it.
    unmount();
    render(<ResetPasswordForm recoveryUserId={id} linkFailure={null} />);
    expect(screen.queryByLabelText("New Password")).toBeNull();
    expect(mockReplace).toHaveBeenCalledWith("/account");
  });

  it("does not go on saying that the visitor is signed in after a sign-out in another tab", async () => {
    const { rerender } = await send("saved-then-out", null);
    expect(screen.getByText(/You are signed in/)).toBeInTheDocument();
    mockAuth = signedInAs(null);
    rerender(<ResetPasswordForm recoveryUserId="saved-then-out" linkFailure={null} />);
    expect(title()).toBe("Password updated");
    expect(screen.queryByText(/You are signed in/)).toBeNull();
    expect(screen.getByText("Use your new password the next time you sign in.")).toBeInTheDocument();
  });

  it("keeps the form after any other refusal", async () => {
    await send("again", { code: "samePassword", message: "Choose another one." });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose another one.");
    expect(title()).toBe("Set new password");
  });
});

describe("the owner of a new account", () => {
  const profile = { username: "ash" as string | null };
  const open = (props: object = {}, id = "n1") => {
    mockAuth = { ...signedInAs(id), profile, updatePassword: jest.fn().mockResolvedValue({ error: null }) };
    return render(<ResetPasswordForm recoveryUserId={id} newAccountId={id} linkFailure={null} {...props} />);
  };

  it("reads why to choose a password, and what the username is", () => {
    open();
    expect(title()).toBe("Choose your password");
    expect(screen.getByText(/Your email address is confirmed\..*more than once/)).toBeInTheDocument();
    expect(screen.getByText("The username is ash. You can change it in Account Settings afterwards.")).toBeInTheDocument();
  });

  it("is told when there is no username", () => {
    profile.username = null;
    open();
    expect(screen.getByText(/^This account has no username yet\./)).toBeInTheDocument();
    profile.username = "ash";
  });

  it("gets a new link when the last one was opened too long ago", () => {
    open({ recoveryUserId: null });
    expect(title()).toBe("Choose your password");
    expect(screen.queryByLabelText("New Password")).toBeNull();
    expect(screen.getByRole("link", { name: "Request New Link" })).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each([
    ["/", "Go to your portfolio", "/portfolio"],
    ["/box-calculator?recipe=abc", "Go back to where you were", "/box-calculator?recipe=abc"],
  ])("goes on from there (%s)", async (returnTo, name, href) => {
    open({ returnTo }, `n-${name}`);
    for (const label of ["New Password", "Confirm New Password"]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: "Different-horse-battery-2" } });
    }
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Update Password" }));
    });
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
  });
});
