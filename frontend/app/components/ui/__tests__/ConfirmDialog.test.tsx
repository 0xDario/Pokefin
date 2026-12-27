import { useRef, useState, type ComponentProps } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import ConfirmDialog from "../ConfirmDialog";

type Props = ComponentProps<typeof ConfirmDialog>;

function renderDialog(props: Partial<Props> = {}) {
  const onConfirm = jest.fn();
  const onDismiss = jest.fn();
  render(
    <ConfirmDialog
      title="Delete this holding?"
      confirmLabel="Delete holding"
      onConfirm={onConfirm}
      onDismiss={onDismiss}
      {...props}
    >
      <p>Surging Sparks Booster Box will be removed.</p>
    </ConfirmDialog>
  );
  const dialog = screen.getByRole("dialog", { name: "Delete this holding?" }) as HTMLDialogElement;
  return { onConfirm, onDismiss, dialog };
}

it("opens on mount, is described by its body, and focuses Cancel", () => {
  const { dialog } = renderDialog();
  expect(dialog).toHaveAttribute("open");
  expect(dialog).toHaveAccessibleDescription("Surging Sparks Booster Box will be removed.");
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
});

it("requires the confirmation text, in capitals or not, and keeps it from being translated", () => {
  const { onConfirm, dialog } = renderDialog({ confirmText: "DELETE" });
  const input = within(dialog).getByLabelText(/Type DELETE to confirm/);
  const confirm = within(dialog).getByRole("button", { name: "Delete holding" });
  expect(document.activeElement).toBe(input);
  expect(confirm).toBeDisabled();
  expect(within(dialog).getByText("DELETE")).toHaveAttribute("translate", "no");
  fireEvent.change(input, { target: { value: "delet" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(input, { target: { value: "delete " } });
  expect(confirm).toBeEnabled();
  fireEvent.change(input, { target: { value: "DELETE" } });
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it("dismisses on Cancel, Escape and a cancel request", () => {
  const { onDismiss, dialog } = renderDialog();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(onDismiss).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onDismiss).toHaveBeenCalledTimes(2);
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(onDismiss).toHaveBeenCalledTimes(3);
});

it("dismisses on a backdrop click but not on a click inside the panel", () => {
  const { onDismiss, dialog } = renderDialog();
  const body = screen.getByText(/will be removed/);
  fireEvent.pointerDown(body);
  fireEvent.click(body);
  expect(onDismiss).not.toHaveBeenCalled();
  // A press that starts inside and ends on the backdrop does not dismiss.
  fireEvent.pointerDown(body);
  fireEvent.click(dialog);
  expect(onDismiss).not.toHaveBeenCalled();
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it("ignores every dismissal path and disables buttons while busy", () => {
  const { onDismiss, dialog } = renderDialog({ busy: true, busyLabel: "Deleting…" });
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.pointerDown(dialog);
  fireEvent.click(dialog);
  expect(onDismiss).not.toHaveBeenCalled();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: "Deleting…" })).toBeDisabled();
});

it("keeps state in sync when the browser closes the dialog itself", () => {
  const { onDismiss, dialog } = renderDialog();
  act(() => dialog.close());
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

it("reopens instead of dismissing when the browser closes it while busy", () => {
  const { onDismiss, dialog } = renderDialog({ busy: true });
  act(() => dialog.close());
  expect(onDismiss).not.toHaveBeenCalled();
  expect(dialog).toHaveAttribute("open");
});

it("shows a fixed error message as an alert inside the dialog", () => {
  const { dialog } = renderDialog({ error: "We couldn't delete this holding. Please try again." });
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "We couldn't delete this holding. Please try again."
  );
});

it("hands focus to the fallback when the opener is gone, even one that only just appeared", () => {
  function Harness() {
    const [state, setState] = useState<"idle" | "asking" | "done">("idle");
    const fallbackRef = useRef<HTMLButtonElement>(null);
    return (
      <>
        {state === "done" ? (
          <button type="button" ref={fallbackRef}>Start again</button>
        ) : (
          <button type="button" onClick={() => setState("asking")}>Stop</button>
        )}
        {state === "asking" && (
          <ConfirmDialog
            title="Sure?"
            confirmLabel="Yes"
            fallbackFocusRef={fallbackRef}
            onConfirm={() => setState("done")}
            onDismiss={() => setState("idle")}
          >
            <p>Body</p>
          </ConfirmDialog>
        )}
      </>
    );
  }
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Stop" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Yes" }));
  expect(screen.getByRole("button", { name: "Start again" })).toHaveFocus();
});

it("returns focus to the opener and does not call onDismiss again when it unmounts", () => {
  const onDismiss = jest.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        {open && (
          <ConfirmDialog
            title="Sure?"
            confirmLabel="Yes"
            onConfirm={() => {}}
            onDismiss={() => {
              onDismiss();
              setOpen(false);
            }}
          >
            <p>Body</p>
          </ConfirmDialog>
        )}
      </>
    );
  }
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
  // The close() in the unmount cleanup fires "close"; it must not be reported.
  expect(onDismiss).toHaveBeenCalledTimes(1);
});
