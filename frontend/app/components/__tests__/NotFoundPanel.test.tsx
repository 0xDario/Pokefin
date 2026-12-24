import { render, screen } from "@testing-library/react";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import NotFoundPanel from "../NotFoundPanel";

it("explains what happened and offers a way on, without JavaScript", () => {
  render(<NotFoundPanel title="We couldn't find that page" message="It may be mistyped." />);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("We couldn't find that page");
  expect(screen.getByText("It may be mistyped.")).toBeInTheDocument();
  const form = screen.getByRole("search");
  expect(form).toHaveAttribute("action", "/prices");
  expect(form).toHaveAttribute("method", "get");
  expect(screen.getByRole("searchbox")).toHaveAttribute("name", "q");
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/prices", "/market", "/"]);
});
