/**
 * Header auth slot (F124): no skeleton, no "Sign In" flash for signed-in
 * users while the first session check is pending.
 */
import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import Header from "../Header";

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    prefetch: jest.fn(),
    refresh: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
  }),
}));

// Plain anchor: no router context needed, and preventDefault stops jsdom
// from attempting (and logging) a real navigation when a link is clicked.
jest.mock("next/link", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  type MockLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: boolean | null;
    children?: ReactNode;
  };
  function MockLink({ href, prefetch, onClick, children, ...rest }: MockLinkProps) {
    void prefetch;
    return createElement(
      "a",
      {
        ...rest,
        href,
        onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          onClick?.(event);
        },
      },
      children
    );
  }
  return { __esModule: true, default: MockLink };
});

const USER = { id: "u1", email: "ash@example.com" };
const ANONYMOUS = {
  user: null as typeof USER | null,
  profile: null as { id: string; username: string; email: string } | null,
  sessionStatus: "anonymous" as "unknown" | "anonymous" | "authenticated",
  loading: false,
  signOut: jest.fn(),
};
const SIGNED_IN = {
  ...ANONYMOUS,
  user: USER,
  profile: { ...USER, username: "ash" },
  sessionStatus: "authenticated" as const,
};

let mockAuth: typeof ANONYMOUS;
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

const avatar = () => screen.queryByRole("button", { name: /ash/ });

it("holds the slot invisibly while the first check is pending", () => {
  mockAuth = { ...ANONYMOUS, sessionStatus: "unknown", loading: true };
  const { container } = render(<Header />);
  expect(container.querySelector(".animate-pulse")).toBeNull();
  expect(screen.queryByRole("link", { name: "Sign In" })).toBeNull();
  expect(screen.getByText("Sign In").closest('[aria-hidden="true"]')).toHaveClass("invisible");
  expect(avatar()).toBeNull();
});

it.each([
  ["the first check failed", { ...ANONYMOUS, sessionStatus: "unknown" as const }],
  ["signed out", ANONYMOUS],
  ["a user is present without an authoritative answer", { ...ANONYMOUS, user: USER, sessionStatus: "unknown" as const }],
])("shows the sign-in links when %s", (_label, auth) => {
  mockAuth = auth;
  render(<Header />);
  for (const name of ["Sign In", "Sign Up"]) {
    const link = screen.getByRole("link", { name });
    expect(link.closest('[aria-hidden="true"], .invisible')).toBeNull();
  }
  expect(avatar()).toBeNull();
});

it.each([false, true])("shows the username when signed in (loading: %s)", (loading) => {
  mockAuth = { ...SIGNED_IN, loading };
  render(<Header />);
  expect(avatar()).not.toBeNull();
  expect(screen.queryByText("Sign In")).toBeNull();
});

describe("signing out", () => {
  const signOutOn = async (path: string, error: string | null = null, movesTo = path) => {
    cleanup();
    mockPush.mockReset();
    mockReplace.mockReset();
    window.history.replaceState(null, "", path);
    mockAuth = {
      ...SIGNED_IN,
      signOut: jest.fn(async () => {
        window.history.replaceState(null, "", movesTo);
        return { error };
      }),
    };
    render(<Header />);
    fireEvent.click(avatar()!);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign Out" })); });
  };
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("goes home, and Back returns to a page that is there for everybody", async () => {
    await signOutOn("/market?q=box");
    expect(mockPush.mock.calls).toEqual([["/"]]);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each(["/portfolio", "/account"])("leaves no step in the history that leads back to %s", async (path) => {
    await signOutOn(path);
    expect(mockReplace.mock.calls).toEqual([["/"]]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("leaves a visitor on the page opened while it took its time", async () => {
    await signOutOn("/prices", null, "/market?q=box");
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    // Unless that page is only for signed-in visitors.
    await signOutOn("/prices", null, "/portfolio");
    expect(mockReplace.mock.calls).toEqual([["/"]]);
  });

  it("stays on the page when it failed", async () => {
    await signOutOn("/portfolio", "We couldn't sign you out.");
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
