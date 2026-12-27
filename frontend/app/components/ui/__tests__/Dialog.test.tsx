import { useRef, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import Dialog from "../Dialog";

// The showModal spy below is installed per test; undo it so the polyfill is intact.
afterEach(() => {
  jest.restoreAllMocks();
});

function Harness({
  mountWhileOpen = false,
  withInitialFocus = false,
  onCloseSpy = () => {},
}: {
  mountWhileOpen?: boolean;
  withInitialFocus?: boolean;
  onCloseSpy?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialog = (
    <Dialog
      open={open}
      onClose={() => {
        onCloseSpy();
        setOpen(false);
      }}
      title="Test dialog"
      initialFocusRef={withInitialFocus ? inputRef : undefined}
    >
      <div className="p-4">
        <label htmlFor="field">Field</label>
        <input id="field" ref={inputRef} />
      </div>
    </Dialog>
  );
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {mountWhileOpen ? open && dialog : dialog}
    </>
  );
}

function openDialog() {
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus(); // fireEvent.click does not move focus in jsdom
  fireEvent.click(opener);
  return screen.getByRole("dialog", { name: "Test dialog" });
}

describe.each([false, true])("mounted only while open: %s", (mountWhileOpen) => {
  it("is not exposed while closed", () => {
    render(<Harness mountWhileOpen={mountWhileOpen} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens once as a modal, with focus on the close button", () => {
    const showModal = jest.spyOn(HTMLDialogElement.prototype, "showModal");
    render(<Harness mountWhileOpen={mountWhileOpen} />);
    const dialog = openDialog();
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("puts focus on the given field", () => {
    render(<Harness mountWhileOpen={mountWhileOpen} withInitialFocus />);
    openDialog();
    expect(screen.getByLabelText("Field")).toHaveFocus();
  });

  it("closes once on Escape and gives focus back to the opener", () => {
    const onCloseSpy = jest.fn();
    render(<Harness mountWhileOpen={mountWhileOpen} withInitialFocus onCloseSpy={onCloseSpy} />);
    openDialog();
    fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("closes with the close button and gives focus back to the opener", () => {
    const onCloseSpy = jest.fn();
    render(<Harness mountWhileOpen={mountWhileOpen} onCloseSpy={onCloseSpy} />);
    openDialog();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });
});

function renderOpen() {
  const onClose = jest.fn();
  const view = render(
    <Dialog open onClose={onClose} title="T">
      <input aria-label="child" />
    </Dialog>
  );
  return { ...view, onClose, dialog: screen.getByRole<HTMLDialogElement>("dialog") };
}

it("stays open when a child already used the Escape key", () => {
  const onClose = jest.fn();
  render(
    <Dialog open onClose={onClose} title="T">
      <input onKeyDown={(e) => e.preventDefault()} aria-label="child" />
    </Dialog>
  );
  fireEvent.keyDown(screen.getByLabelText("child"), { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
});

it("stays open for an Escape that only cancels an IME composition", () => {
  const { onClose } = renderOpen();
  fireEvent.keyDown(screen.getByLabelText("child"), { key: "Escape", isComposing: true });
  expect(onClose).not.toHaveBeenCalled();
});

it("routes the browser's own cancel request (Android back) through onClose", () => {
  const { dialog, onClose } = renderOpen();
  expect(fireEvent(dialog, new Event("cancel", { cancelable: true }))).toBe(false);
  expect(onClose).toHaveBeenCalledTimes(1);
});

// A file field reports "cancel" when the picker is dismissed or the same file
// is chosen again, and that event bubbles to the dialog.
it.each(["cancel", "close"])("ignores a %s event that a control inside it fired", (type) => {
  const onClose = jest.fn();
  render(
    <Dialog open onClose={onClose} title="T">
      <input type="file" aria-label="file" />
    </Dialog>
  );
  const event = new Event(type, { bubbles: true, cancelable: true });
  expect(fireEvent(screen.getByLabelText("file"), event)).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

it("closes on a backdrop click, not on a drag that ends there or a click inside", () => {
  const { dialog, onClose } = renderOpen();
  const input = screen.getByLabelText("child");

  fireEvent.pointerDown(input);
  fireEvent.click(dialog); // text selection dragged out of the panel
  fireEvent.pointerDown(input);
  fireEvent.click(input);
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("stays open on a backdrop click when that is switched off, but not on Escape", () => {
  const onClose = jest.fn();
  render(<Dialog open onClose={onClose} title="Import" closeOnBackdrop={false}>child</Dialog>);
  const dialog = screen.getByRole("dialog");
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("tells the parent when the browser closed it", () => {
  const { dialog, onClose } = renderOpen();
  act(() => {
    dialog.close();
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("opens again when the browser closed it but the parent keeps it open, to ask first", () => {
  const { dialog, onClose } = renderOpen();
  act(() => dialog.close());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog).toHaveAttribute("open");
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
});

it("stays open on the second click of a double-click", () => {
  const { dialog, onClose } = renderOpen();
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog, { detail: 2 });
  expect(onClose).not.toHaveBeenCalled();
});

it("does not report a close the parent asked for", () => {
  const { rerender, dialog, onClose } = renderOpen();
  rerender(
    <Dialog open={false} onClose={onClose} title="T">
      x
    </Dialog>
  );
  expect(dialog).not.toHaveAttribute("open");
  expect(onClose).not.toHaveBeenCalled();
});

it("brings the opener back in sight, unless the page must stay where it is", () => {
  const focus = jest.spyOn(HTMLElement.prototype, "focus");
  const close = (keepScroll?: boolean) => {
    const view = (open: boolean) => (
      <>
        <button type="button">Opener</button>
        <Dialog open={open} onClose={() => {}} title="Test dialog" keepScroll={keepScroll}>
          Text
        </Dialog>
      </>
    );
    const { rerender, unmount } = render(view(false));
    screen.getByRole("button", { name: "Opener" }).focus();
    rerender(view(true));
    focus.mockClear();
    rerender(view(false));
    expect(screen.getByRole("button", { name: "Opener" })).toHaveFocus();
    unmount();
    return focus.mock.calls;
  };
  expect(close()).toEqual([[{ preventScroll: false }]]);
  focus.mockClear();
  expect(close(true)).toEqual([[{ preventScroll: true }]]);
});
