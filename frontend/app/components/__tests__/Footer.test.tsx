import { act, render, screen, within } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import Footer from "../Footer";

jest.mock("next/navigation", () => ({
  usePathname: () => "/prices",
  useSearchParams: () => new URLSearchParams("gen=3"),
}));

let mockAuth: { user: { id: string } | null; sessionStatus: string };
jest.mock("../../context/AuthContext", () => ({ useAuth: () => mockAuth }));

const accountLinks = () => {
  const column = screen.getByRole("heading", { name: "Account" }).parentElement!;
  return within(column)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
};

it("keeps the year it was sent when the visitor's clock says another one", async () => {
  mockAuth = { user: null, sessionStatus: "anonymous" };
  const container = document.body.appendChild(document.createElement("div"));
  jest.useFakeTimers({ now: new Date("2027-01-01T01:30:00Z") });
  container.innerHTML = renderToString(<Footer />);
  const sent = container.querySelector("footer");
  const onRecoverableError = jest.fn();
  jest.setSystemTime(new Date("2026-12-31T20:30:00Z"));
  let root: Root;
  await act(async () => {
    root = hydrateRoot(container, <Footer />, { onRecoverableError });
  });
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(container.querySelector("footer")).toBe(sent);
  expect(container).toHaveTextContent("© 2027 Pokéfin");
  act(() => root.unmount());
  container.remove();
  jest.useRealTimers();
});

it("offers signing in only to a visitor who is not signed in", () => {
  mockAuth = { user: null, sessionStatus: "anonymous" };
  const { rerender } = render(<Footer />);
  expect(accountLinks()).toEqual([
    ["Sign In", "/auth/login?next=%2Fprices%3Fgen%3D3"],
    ["Sign Up", "/auth/signup?next=%2Fprices%3Fgen%3D3"],
    ["Portfolio", "/portfolio"],
  ]);

  mockAuth = { user: { id: "u1" }, sessionStatus: "authenticated" };
  rerender(<Footer />);
  expect(accountLinks()).toEqual([
    ["My Portfolio", "/portfolio"],
    ["Account Settings", "/account"],
  ]);
});
