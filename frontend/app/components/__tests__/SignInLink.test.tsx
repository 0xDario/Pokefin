import { render, screen } from "@testing-library/react";
import SignInLink from "../SignInLink";

let mockPathname: string;
let mockSearch: string;
jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

it.each([
  ["a page", "/market", "", "/auth/login?next=%2Fmarket"],
  ["a page with filters", "/prices", "gen=3&q=base set", "/auth/login?next=%2Fprices%3Fgen%3D3%26q%3Dbase%2Bset"],
  ["the home page, where a sign-in leads anyway", "/", "", "/auth/login"],
  ["a sign-in page that knows the page", "/auth/signup", "next=%2Fbox-calculator", "/auth/login?next=%2Fbox-calculator"],
  ["a sign-in page that does not", "/auth/forgot-password", "", "/auth/login"],
  ["a sign-in page with a link to another site", "/auth/signup", "next=%2F%2Fexample.com", "/auth/login"],
])("leads back to %s", (_name, pathname, search, href) => {
  mockPathname = pathname;
  mockSearch = search;
  render(<SignInLink href="/auth/login">Sign In</SignInLink>);
  expect(screen.getByRole("link", { name: "Sign In" })).toHaveAttribute("href", href);
});

it("asks search engines not to follow it", () => {
  mockPathname = "/market";
  mockSearch = "";
  render(<SignInLink href="/auth/signup">Sign Up</SignInLink>);
  expect(screen.getByRole("link", { name: "Sign Up" })).toHaveAttribute("rel", "nofollow");
});
