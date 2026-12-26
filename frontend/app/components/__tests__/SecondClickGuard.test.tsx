import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import SecondClickGuard from "../SecondClickGuard";

let clock = 10_000;

// jsdom has no layout. Here the controls stand below each other, `gap` apart,
// the first one at y = 90, and an open dialog lies on top of everything.
let gap: number;
let shift: number;
const controls = () => [...document.querySelectorAll("button, input")];
const rectOf = (element: Element) =>
  element instanceof HTMLDialogElement ? new DOMRect(0, 0, 400, 800) : new DOMRect(50, 90 + shift + gap * controls().indexOf(element), 100, 20);

beforeAll(() => {
  globalThis.DOMRect ??= class {
    constructor(public x: number, public y: number, public width: number, public height: number) {}
  } as unknown as typeof DOMRect;
  document.elementFromPoint = (x, y) =>
    document.querySelector("dialog[open]") ??
    controls().find((control) => {
      const rect = rectOf(control);
      return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
    }) ??
    document.body;
  jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return rectOf(this);
  });
});
afterAll(() => jest.restoreAllMocks());

/** A click at a place and time, as a mouse or a finger makes it. */
function press(element: Element, { after, x = 100, y = 100, pointerType = "mouse" }: { after: number; x?: number; y?: number; pointerType?: string }) {
  clock += after;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y });
  Object.defineProperties(event, { timeStamp: { value: clock }, pointerType: { value: pointerType } });
  fireEvent(element, event);
}

/** The next row moves into the place of the one that goes. */
function List() {
  const [rows, setRows] = useState(["a", "b", "c", "d"]);
  return (
    <>
      <SecondClickGuard />
      {rows.map((row) => (
        <button key={row} onClick={() => setRows((all) => all.filter((other) => other !== row))}>
          {row}
        </button>
      ))}
    </>
  );
}
const rows = () => screen.queryAllByRole("button").map((button) => button.textContent).join("");
const first = () => screen.getAllByRole("button")[0];

beforeEach(() => {
  clock += 10_000;
  gap = 40;
  shift = 0;
});

it("does not let the second and third click of a double click hit what took the first one's place", () => {
  render(<List />);
  press(first(), { after: 0 });
  press(first(), { after: 150 });
  press(first(), { after: 150 });
  expect(rows()).toBe("bcd");
});

it("lets somebody clear a list by clicking the same spot again and again", () => {
  render(<List />);
  for (let i = 0; i < 7; i += 1) press(first(), { after: 300 });
  expect(rows()).toBe("");
});

it.each<[string, Parameters<typeof press>[1]]>([
  ["half a second later", { after: 501 }],
  ["somewhere else with the mouse", { after: 100, x: 110 }],
  ["somewhere else with a finger", { after: 100, y: 140, pointerType: "touch" }],
])("lets a click through that comes %s", (_name, second) => {
  render(<List />);
  press(first(), { after: 0, pointerType: second.pointerType });
  press(first(), second);
  expect(rows()).toBe("cd");
});

it("allows for a finger that does not hit the same spot twice", () => {
  render(<List />);
  press(first(), { after: 0, pointerType: "touch" });
  press(first(), { after: 200, x: 115, y: 112, pointerType: "touch" });
  expect(rows()).toBe("bcd");
});

it("counts a quick second choice of a neighbour that was there all along, however close", () => {
  gap = 24;
  const chosen: string[] = [];
  render(
    <>
      <SecondClickGuard />
      {["USD", "CAD"].map((currency) => (
        <button key={currency} onClick={() => chosen.push(currency)}>
          {currency}
        </button>
      ))}
    </>
  );
  press(screen.getByText("USD"), { after: 0, y: 100, pointerType: "touch" });
  press(screen.getByText("CAD"), { after: 200, y: 122, pointerType: "touch" });
  expect(chosen).toEqual(["USD", "CAD"]);
});

it("counts it also when the first choice has shifted the page a little", () => {
  const chosen: string[] = [];
  const choose = (currency: string) => () => {
    chosen.push(currency);
    // The dialog around them gets shorter, and both move up.
    shift = -10;
  };
  gap = 28;
  render(
    <>
      <SecondClickGuard />
      <button onClick={choose("USD")}>USD</button>
      <button onClick={choose("CAD")}>CAD</button>
    </>
  );
  press(screen.getByText("USD"), { after: 0, y: 100, pointerType: "touch" });
  press(screen.getByText("CAD"), { after: 80, y: 126, pointerType: "touch" });
  expect(chosen).toEqual(["USD", "CAD"]);
});

it("stops the next row of a dense list, which was in reach but has moved", () => {
  gap = 24;
  render(<List />);
  press(first(), { after: 0, pointerType: "touch" });
  press(first(), { after: 150, pointerType: "touch" });
  expect(rows()).toBe("bcd");
});

it("leaves the second click on the same control, the keyboard and click() alone", () => {
  const onClick = jest.fn();
  render(
    <>
      <SecondClickGuard />
      <button onClick={onClick}>One</button>
      <button onClick={onClick}>Two</button>
    </>
  );
  press(screen.getByText("One"), { after: 0 });
  press(screen.getByText("One"), { after: 100 });
  // Enter, and a click made by a script.
  fireEvent.click(screen.getByText("Two"), { detail: 0 });
  screen.getByText("Two").click();
  expect(onClick).toHaveBeenCalledTimes(4);
});

it("does not take the click that a label passes on to its field for a second one", () => {
  const onChange = jest.fn();
  render(
    <>
      <SecondClickGuard />
      <label htmlFor="field">Sealed</label>
      <input id="field" type="checkbox" onChange={onChange} />
    </>
  );
  press(screen.getByText("Sealed"), { after: 0, pointerType: "touch" });
  press(screen.getByRole("checkbox"), { after: 0, pointerType: "touch" });
  expect(onChange).toHaveBeenCalled();
});

it("covers a dialog that opened under the pointer, and the page behind one that closed", () => {
  const seen: string[] = [];
  function Page() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <SecondClickGuard />
        <button onClick={() => { seen.push("ask"); setOpen(true); }}>Delete</button>
        <dialog open={open} data-testid="dialog" onClick={() => { seen.push("dialog"); setOpen(false); }}>
          Delete this holding?
        </dialog>
      </>
    );
  }
  render(<Page />);
  press(screen.getByText("Delete"), { after: 0 });
  press(screen.getByTestId("dialog"), { after: 100 });
  expect(seen).toEqual(["ask"]);
  press(screen.getByTestId("dialog"), { after: 900 });
  press(screen.getByText("Delete"), { after: 100 });
  expect(seen).toEqual(["ask", "dialog"]);
});

describe("across pages", () => {
  const onClick = jest.fn();
  /** This page has just been loaded by a click at (100, 100) on another one. */
  function arrive({ type = "navigate", referrer = "https://www.pokefin.ca/" } = {}) {
    performance.getEntriesByType = () => [{ type }] as unknown as PerformanceEntryList;
    Object.defineProperty(document, "referrer", { value: referrer, configurable: true });
    sessionStorage.setItem("lastClick", JSON.stringify({ at: performance.timeOrigin + clock, x: 100, y: 100 }));
    delete (window as { guardsAcrossPages?: boolean }).guardsAcrossPages;
    render(
      <>
        <SecondClickGuard />
        <button onClick={onClick}>Volume</button>
      </>
    );
  }
  beforeEach(() => onClick.mockClear());
  const pressVolume = (at: Parameters<typeof press>[1]) => press(screen.getByText("Volume"), at);

  it("stops the second and third click when the first one has loaded this page", () => {
    arrive();
    pressVolume({ after: 150, x: 112, y: 95, pointerType: "touch" });
    pressVolume({ after: 150, pointerType: "touch" });
    expect(onClick).not.toHaveBeenCalled();
    pressVolume({ after: 300, pointerType: "touch" });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Parameters<typeof press>[1]]>([
    ["half a second later", { after: 501 }],
    ["somewhere else with the mouse", { after: 100, x: 110 }],
    ["somewhere else with a finger", { after: 100, x: 140, pointerType: "touch" }],
  ])("lets a click through that comes %s", (_name, second) => {
    arrive();
    pressVolume(second);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["was reloaded", { type: "reload" }],
    ["was opened by its address", { referrer: "" }],
  ])("lets a click through on a page that %s", (_name, how) => {
    arrive(how);
    pressVolume({ after: 100 });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("leaves the keyboard and click() alone", () => {
    arrive();
    screen.getByText("Volume").click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("remembers a click for the next page", () => {
    arrive();
    pressVolume({ after: 5000, x: 70, y: 95 });
    expect(JSON.parse(sessionStorage.getItem("lastClick")!)).toEqual({ at: performance.timeOrigin + clock, x: 70, y: 95 });
  });
});
