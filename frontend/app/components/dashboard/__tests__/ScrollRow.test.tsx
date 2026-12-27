import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import ScrollRow from "../ScrollRow";

const row = (name: string) => <ScrollRow name={name} className="row">cards</ScrollRow>;

it("is where it was when the visitor comes back, each row for itself", () => {
  const first = render(row("A"));
  expect(first.container.firstElementChild!.scrollLeft).toBe(0);
  first.container.firstElementChild!.scrollLeft = 300;
  first.unmount();
  expect(render(row("B")).container.firstElementChild!.scrollLeft).toBe(0);
  expect(render(row("A")).container.firstElementChild!.scrollLeft).toBe(300);
});

it("stays where it was scrolled to before the page's scripts arrived", () => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(row("C"));
  container.firstElementChild!.scrollLeft = 120;
  render(row("C"), { container, hydrate: true });
  expect(container.firstElementChild!.scrollLeft).toBe(120);
});
