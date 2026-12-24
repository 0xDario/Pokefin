import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockSignIn = jest.fn();
let mockSearch = "";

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
  useAuth: () => ({ signIn: mockSignIn }),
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
  mockReplace.mockReset();
  mockPush.mockReset();
  mockSignIn.mockReset().mockResolvedValue({ error: null });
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

it("says so when an email link did not work", () => {
  mockSearch = "?error=auth_link";
  render(<LoginForm />);
  expect(screen.getByRole("status")).toHaveTextContent("That link is invalid or has expired");
});

it("shows no notice otherwise", () => {
  mockSearch = "";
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
