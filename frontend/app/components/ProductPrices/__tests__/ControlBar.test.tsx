import { fireEvent, render, screen } from "@testing-library/react";
import ControlBar from "../controls/ControlBar";

const noop = () => {};

function renderBar() {
  render(
    <ControlBar
      selectedGeneration="all"
      availableGenerations={[]}
      onGenerationChange={noop}
      searchTerm=""
      onSearchChange={noop}
      chartTimeframe="3M"
      onChartTimeframeChange={noop}
    />
  );
  const trigger = screen.getByRole("button", { name: /Filters/ });
  const panel = document.getElementById(trigger.getAttribute("aria-controls")!)!;
  return { trigger, panel };
}

// jsdom does not load Tailwind, so these check the classes that hide the panel.
it("takes the closed filter panel out of the tab order, without max-height", () => {
  const { trigger, panel } = renderBar();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(panel).toHaveClass("grid-rows-[0fr]", "invisible", "md:visible");
  expect(panel.className).not.toContain("max-h-");
  expect(panel).toContainElement(screen.getByRole("textbox"));
});

it("opens the panel, and Done closes it and returns focus to the trigger", () => {
  const { trigger, panel } = renderBar();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(panel).toHaveClass("grid-rows-[1fr]", "visible");
  expect(panel).not.toHaveClass("invisible");

  const done = screen.getByRole("button", { name: "Done" });
  done.focus();
  fireEvent.click(done);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(panel).toHaveClass("grid-rows-[0fr]", "invisible");
  expect(trigger).toHaveFocus();
});

it("does the same on Enter in the search field, and says Search on a phone's keyboard", () => {
  const { trigger, panel } = renderBar();
  const search = screen.getByRole("textbox", { name: "Search products" });
  expect(search).toHaveAttribute("enterkeyhint", "search");
  fireEvent.click(trigger);
  search.focus();
  // Enter that takes over a word from an input method is part of typing.
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  // False: the key does not go on to the trigger, which would open the panel again.
  expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(panel).toHaveClass("invisible");
  expect(trigger).toHaveFocus();
});
