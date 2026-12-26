/**
 * Header menus (F022): the mobile menu must close from its own X button,
 * Escape must close either menu and return focus to its trigger, and both
 * toggles must expose their state to assistive technology.
 */
import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import Header from "../Header";

let mockPathname = "/";
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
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

type MockAuth = {
  user: { id: string; email: string } | null;
  profile: { username: string } | null;
  sessionStatus: "unknown" | "anonymous" | "authenticated";
  loading: boolean;
  signOut: jest.Mock;
};

let mockAuth: MockAuth;

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => mockAuth,
}));

beforeEach(() => {
  mockAuth = { user: null, profile: null, sessionStatus: "anonymous", loading: false, signOut: jest.fn() };
});

// A real tap or mouse click dispatches mousedown, then click, and React
// flushes the discrete mousedown update in the microtask checkpoint between
// them. Each dispatch in its own act() reproduces that gap. A single
// fireEvent.click would skip mousedown and hide the bug.
async function tap(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

const mobileToggle = () => screen.getByRole("button", { name: /main menu/i });
const mobilePanel = () => document.getElementById("mobile-nav");

describe("Header mobile menu", () => {
  it("opens from the hamburger and exposes its state", async () => {
    render(<Header />);
    const toggle = mobileToggle();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAccessibleName("Open main menu");
    expect(mobilePanel()).toBeNull();

    await tap(toggle);

    expect(mobilePanel()).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-controls", "mobile-nav");
    expect(toggle).toHaveAccessibleName("Close main menu");
  });

  it("closes when the X is tapped (mousedown then click)", async () => {
    render(<Header />);
    const toggle = mobileToggle();
    await tap(toggle);
    expect(mobilePanel()).not.toBeNull();

    await tap(toggle);

    expect(mobilePanel()).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on keyboard activation of the X (click only)", () => {
    render(<Header />);
    const toggle = mobileToggle();
    fireEvent.click(toggle);
    expect(mobilePanel()).not.toBeNull();
    fireEvent.click(toggle);
    expect(mobilePanel()).toBeNull();
  });

  it("closes on Escape and returns focus to the toggle", async () => {
    render(<Header />);
    const toggle = mobileToggle();
    await tap(toggle);
    const link = within(mobilePanel()!).getByRole("link", { name: "Prices" });
    link.focus();
    expect(link).toHaveFocus();

    fireEvent.keyDown(link, { key: "Escape" });

    expect(mobilePanel()).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it("ignores keys other than Escape", async () => {
    render(<Header />);
    await tap(mobileToggle());
    const link = within(mobilePanel()!).getByRole("link", { name: "Prices" });
    fireEvent.keyDown(link, { key: "Enter" });
    expect(mobilePanel()).not.toBeNull();
  });

  it("closes on a tap outside the header", async () => {
    render(<Header />);
    await tap(mobileToggle());
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(mobilePanel()).toBeNull();
  });

  it("closes when the focus moves on to the page, and stays open when it is lost", async () => {
    render(
      <>
        <Header />
        <button>Import</button>
      </>
    );
    const toggle = mobileToggle();
    await tap(toggle);
    const link = within(mobilePanel()!).getByRole("link", { name: "Prices" });
    act(() => toggle.focus());
    act(() => link.focus());
    act(() => toggle.focus());
    expect(mobilePanel()).not.toBeNull();
    // Safari does not focus a link that is clicked: nothing takes the focus.
    act(() => toggle.blur());
    expect(mobilePanel()).not.toBeNull();
    act(() => link.focus());
    act(() => screen.getByRole("button", { name: "Import" }).focus());
    expect(mobilePanel()).toBeNull();
    expect(screen.getByRole("button", { name: "Import" })).toHaveFocus();
  });

  it("closes when a link in the panel is chosen", async () => {
    render(<Header />);
    await tap(mobileToggle());
    fireEvent.click(within(mobilePanel()!).getByRole("link", { name: "Prices" }));
    expect(mobilePanel()).toBeNull();
  });
});

describe("Header user dropdown", () => {
  beforeEach(() => {
    mockAuth = {
      ...mockAuth,
      sessionStatus: "authenticated",
      user: { id: "u1", email: "ash@example.com" },
      profile: { username: "ash" },
    };
  });

  const userMenu = () => document.getElementById("user-menu");

  it("toggles with aria-expanded and closes on Escape with focus restored", async () => {
    render(<Header />);
    const trigger = screen.getByRole("button", { name: /ash/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await tap(trigger);
    expect(userMenu()).not.toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveAttribute("aria-controls", "user-menu");

    const account = within(userMenu()!).getByRole("link", { name: "Account Settings" });
    account.focus();
    fireEvent.keyDown(account, { key: "Escape" });

    expect(userMenu()).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("closes when the focus leaves it", async () => {
    render(<Header />);
    const trigger = screen.getByRole("button", { name: /ash/i });
    await tap(trigger);
    act(() => within(userMenu()!).getByRole("button", { name: "Sign Out" }).focus());
    expect(userMenu()).not.toBeNull();
    act(() => mobileToggle().focus());
    expect(userMenu()).toBeNull();
  });

  it("closes when the trigger is tapped again", async () => {
    render(<Header />);
    const trigger = screen.getByRole("button", { name: /ash/i });
    await tap(trigger);
    await tap(trigger);
    expect(userMenu()).toBeNull();
  });

  it("goes to the home page after signing out, and stays when that failed", async () => {
    const signOut = async (error: string | null) => {
      mockPush.mockClear();
      mockAuth.signOut = jest.fn().mockResolvedValue({ error });
      const { unmount } = render(<Header />);
      await tap(screen.getByRole("button", { name: /ash/i }));
      await act(async () => {
        fireEvent.click(within(userMenu()!).getByRole("button", { name: "Sign Out" }));
      });
      expect(userMenu()).toBeNull();
      unmount();
    };
    await signOut("We couldn't sign you out.");
    expect(mockPush).not.toHaveBeenCalled();
    await signOut(null);
    expect(mockPush).toHaveBeenCalledWith("/");
  });
});

it("closes both menus when the page changes without a click in them (Back)", async () => {
  mockAuth = {
    ...mockAuth,
    sessionStatus: "authenticated",
    user: { id: "u1", email: "ash@example.com" },
    profile: { username: "ash" },
  };
  mockPathname = "/market";
  const { rerender } = render(<Header />);
  await tap(screen.getByRole("button", { name: /ash/i }));
  await tap(screen.getByRole("button", { name: "Open main menu" }));
  expect(document.getElementById("mobile-nav")).not.toBeNull();
  mockPathname = "/";
  rerender(<Header />);
  expect(document.getElementById("mobile-nav")).toBeNull();
  expect(document.getElementById("user-menu")).toBeNull();
});

it("has the currency switch, except where the page has its own", () => {
  mockPathname = "/market";
  const { rerender } = render(<Header />);
  expect(screen.getByRole("group", { name: "Currency" })).toBeInTheDocument();
  mockPathname = "/box-calculator";
  rerender(<Header />);
  expect(screen.queryByRole("group", { name: "Currency" })).toBeNull();
  mockPathname = "/";
});
