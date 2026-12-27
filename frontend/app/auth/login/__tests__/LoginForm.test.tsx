import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSignIn = jest.fn();
const mockRefresh = jest.fn();
let mockSearch = "";
let mockStatus = "anonymous";
let mockNotice: string | null = null;

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush, refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

jest.mock("../../../context/AuthContext", () => ({
  UNKNOWN_RETRY_DELAYS_MS: [2_000, 60_000],
  useAuth: () => ({
    signIn: mockSignIn,
    refreshSession: mockRefresh,
    sessionStatus: mockStatus,
    sessionNotice: mockNotice,
    user: mockStatus === "authenticated" ? { id: "u1", email: "ash@example.com" } : null,
    profile: mockStatus === "authenticated" ? { id: "u1", username: "ash" } : null,
  }),
}));

// Issues a token on mount so the submit button enables. A plain function
// component is enough: in React 19 `ref` is an ordinary prop, so WP02's
// ref={turnstileRef} is accepted and simply stays unset (the component calls
// turnstileRef.current?.reset(), which is then a no-op).
jest.mock("@marsidev/react-turnstile", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  function MockTurnstile({ onSuccess }: { onSuccess?: (token: string) => void }) {
    React.useEffect(() => {
      onSuccess?.("test-token");
    }, [onSuccess]);
    return null;
  }
  return { Turnstile: MockTurnstile };
});

import LoginForm from "../LoginForm";

async function signInWith(search: string) {
  mockSearch = search;
  render(<LoginForm />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ash@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pikachu-pikachu" } });
  const button = screen.getByRole("button", { name: "Sign In" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

beforeEach(() => {
  mockStatus = "anonymous";
  mockNotice = null;
  mockReplace.mockReset();
  mockPush.mockReset();
  mockSignIn.mockReset().mockResolvedValue({ error: null });
  mockRefresh.mockReset().mockResolvedValue(true);
});

it.each([
  ["?next=%2Fportfolio", "/portfolio"],
  ["?next=/account", "/account"],
  ["", "/"],
  ["?next=%2F%2Fevil.com", "/"],
  ["?next=https%3A%2F%2Fevil.com", "/"],
  ["?next=%2Fauth%2Flogin", "/"],
  ["?redirect=%2Fportfolio", "/"],
])("after sign-in with %s it replaces to %s", async (search, expected) => {
  await signInWith(search);
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith(expected));
  expect(mockPush).not.toHaveBeenCalled();
});

it("stays on the form when signing in fails", async () => {
  mockSignIn.mockResolvedValue({ error: { message: "Invalid login credentials" } });
  await signInWith("?next=%2Fportfolio");
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid login credentials");
  expect(mockReplace).not.toHaveBeenCalled();
});

it.each([
  ["?error=auth_link", "That link is invalid, has expired or was already used. Sign in below."],
  ["?error=other_browser", "opened in a different browser"],
  ["?error=unavailable", "couldn't sign you in from that link"],
  ["?notice=confirmed", "Your email address is confirmed. Sign in below."],
  ["?notice=session_ended", "Your session has ended. Changes you had not saved may be lost. Sign in to continue."],
])("says why the visitor is here (%s)", (search, text) => {
  mockSearch = search;
  render(<LoginForm />);
  expect(screen.getByRole("status")).toHaveTextContent(text);
  expect(screen.getByLabelText("Password")).toBeVisible();
});

// For example the confirmation link, opened a second time.
it.each([
  ["?error=auth_link", "already used. You don't need it: you are signed in."],
  ["?error=other_browser", "You don't need it: you are signed in."],
  ["?error=unavailable", "You are still signed in."],
  ["?notice=confirmed", "Your email address is confirmed, and you are signed in."],
])("shows no form to a signed-in visitor whom a link led here (%s)", async (search, text) => {
  mockSearch = `${search}&next=%2Fportfolio`;
  mockStatus = "authenticated";
  render(<LoginForm />);
  expect(await screen.findByRole("heading", { name: "You are signed in" })).toBeVisible();
  expect(screen.getByText(new RegExp(text.replace(/[.?]/g, "\\$&")))).toHaveTextContent("This account is ash.");
  expect(screen.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/portfolio");
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(mockReplace).not.toHaveBeenCalled();
});

it("sends a visitor who is already signed in on", async () => {
  mockSearch = "?next=%2Faccount";
  mockStatus = "authenticated";
  render(<LoginForm />);
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/account"));
});

// The page that sent the visitor here knows that the session has ended. This
// tab does not yet, and would send them back.
it.each([
  ["the server says that the session has ended", true],
  ["the server does not answer", false],
])("keeps the form when %s", async (_name, answered) => {
  mockSearch = "?next=%2Faccount&notice=session_ended";
  mockStatus = "authenticated";
  mockRefresh.mockImplementation(async () => {
    if (answered) mockStatus = "anonymous";
    return answered;
  });
  render(<LoginForm />);
  await act(async () => {});
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Your session has ended. Changes you had not saved may be lost. Sign in to continue.");
  expect(screen.getByLabelText("Password")).toBeVisible();
});

it("sends a signed-in visitor on as soon as a check that failed gets an answer", async () => {
  jest.useFakeTimers();
  try {
    const passes = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    mockSearch = "?next=%2Faccount";
    mockStatus = "authenticated";
    mockRefresh.mockResolvedValue(false);
    const { unmount } = render(<LoginForm />);
    await passes(2_000 + 60_000);
    expect(mockRefresh).toHaveBeenCalledTimes(3);
    expect(mockReplace).not.toHaveBeenCalled();
    mockRefresh.mockResolvedValue(true);
    await passes(60_000);
    expect(mockReplace).toHaveBeenCalledWith("/account");
    unmount();
    await passes(120_000);
    expect(mockRefresh).toHaveBeenCalledTimes(4);
  } finally {
    jest.useRealTimers();
  }
});

it("offers a new link when the address was never confirmed", async () => {
  mockSignIn.mockResolvedValue({ error: { message: "Please confirm", code: "emailNotConfirmed" } });
  await signInWith("");
  expect(await screen.findByRole("button", { name: "Send me a new confirmation link" })).toBeVisible();
});

it.each([
  ["session_ended", "Your session has ended. Changes you had not saved may be lost. Sign in to continue."],
  ["nothing_changed", "so nothing was saved or changed."],
  ["password_unclear", "try the new one."],
])("says that the session ended while the site was open (%s)", (notice, text) => {
  mockNotice = notice;
  render(<LoginForm />);
  expect(screen.getByRole("status")).toHaveTextContent(text);
});

it.each(["", "?notice=whatever"])("shows no notice otherwise (%s)", (search) => {
  mockSearch = search;
  render(<LoginForm />);
  expect(screen.queryByRole("status")).toBeNull();
});

it.each([
  ["?next=%2Fportfolio", "/portfolio"],
  ["?next=%2F%2Fevil.com", "/"],
])("carries %s in the form as %s", (search, expected) => {
  mockSearch = search;
  const { container } = render(<LoginForm />);
  expect(container.querySelector('input[type="hidden"][name="next"]')).toHaveValue(expected);
});

it("stays busy after a sign-in that worked, until it turns out that the browser did not keep it", async () => {
  mockSearch = "?next=%2Fportfolio";
  const { rerender } = render(<LoginForm />);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ash@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pikachu-pikachu" } });
  mockSignIn.mockImplementation(async () => {
    mockStatus = "authenticated";
    return { error: null };
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Sign In" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/portfolio"));
  expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();

  // /portfolio led back here.
  mockStatus = "anonymous";
  rerender(<LoginForm />);
  expect(screen.getByRole("button", { name: "Sign In" })).toBeInTheDocument();
  expect(screen.getByLabelText("Password")).toHaveValue("pikachu-pikachu");
});
