import { render, screen, within } from "@testing-library/react";
import Footer from "../Footer";

jest.mock("next/navigation", () => ({ usePathname: () => "/prices" }));

let mockAuth: { user: { id: string } | null; sessionStatus: string };
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

const accountLinks = () => {
  const column = screen.getByRole("heading", { name: "Account" }).parentElement!;
  return within(column)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
};

it("offers signing in only to a visitor who is not signed in", () => {
  mockAuth = { user: null, sessionStatus: "anonymous" };
  const { rerender } = render(<Footer />);
  expect(accountLinks()).toEqual([
    ["Sign In", "/auth/login"],
    ["Sign Up", "/auth/signup"],
    ["Portfolio", "/portfolio"],
  ]);

  mockAuth = { user: { id: "u1" }, sessionStatus: "authenticated" };
  rerender(<Footer />);
  expect(accountLinks()).toEqual([
    ["My Portfolio", "/portfolio"],
    ["Account Settings", "/account"],
  ]);
});
