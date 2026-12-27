"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";

type DialogSize = "md" | "lg";

// One class per size: passing a second max-w-* through className would make
// the winner depend on CSS order, not on class order.
const SIZE_CLASS: Record<DialogSize, string> = {
  md: "max-w-lg",
  lg: "max-w-3xl",
};

export interface DialogProps {
  /** Opens with showModal() when true, closes when false. */
  open: boolean;
  /**
   * Called for every close request: Escape, the X button, a backdrop click,
   * the browser's own cancel/close. Must be idempotent (it can be called twice
   * for one Escape in some browsers) and should set `open` to false or unmount.
   */
  onClose: () => void;
  /** Visible heading; also the dialog's accessible name. */
  title: ReactNode;
  children: ReactNode;
  /** Optional action bar pinned below the scrolling body. */
  footer?: ReactNode;
  /** Element to focus after opening. Defaults to the close button. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** id of an element inside children that describes the dialog. */
  descriptionId?: string;
  size?: DialogSize;
  /** Default true. False when a stray click outside would lose something. */
  closeOnBackdrop?: boolean;
  closeLabel?: string;
  /** Set when the focus goes back to a control that is out of sight, and the page must stay where it is. */
  keepScroll?: boolean;
}

/**
 * Modal dialog on the native <dialog> element. showModal() puts it in the top
 * layer and makes the rest of the page inert (focus containment and no
 * reachable background controls, WCAG 2.4.3 / 4.1.2). This component adds
 * what the element does not do consistently: explicit initial focus, focus
 * restore on close and on unmount, Escape handled as a keydown so a child
 * (the product combobox) can claim it first, and backdrop click to close.
 */
export default function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  initialFocusRef,
  descriptionId,
  size = "md",
  closeOnBackdrop = true,
  closeLabel = "Close",
  keepScroll = false,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Set when WE call close() because `open` went false or we unmounted, so the
  // resulting native "close" event is not reported back to the parent.
  const closingFromPropRef = useRef(false);
  // A click whose press started inside the panel (for example a text
  // selection drag) and ended on the backdrop must not close the dialog.
  const pressStartedOnBackdropRef = useRef(false);
  const titleId = useId();
  // How often the browser closed the dialog on its own.
  const [forcedCloses, setForcedCloses] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    // Explicit focus: React's autoFocus runs at commit, before this effect,
    // while the dialog is still closed, so it would be a no-op.
    (initialFocusRef?.current ?? closeButtonRef.current)?.focus();

    return () => {
      if (dialog.open) {
        closingFromPropRef.current = true;
        dialog.close();
      }
      // Scrolls to the opener when it has moved, e.g. because a list is sorted anew.
      if (opener && opener.isConnected) opener.focus({ preventScroll: keepScroll });
    };
    // `forcedCloses`: opened again when the parent keeps it open, e.g. to ask first.
  }, [open, initialFocusRef, keepScroll, forcedCloses]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    // A child (the combobox closing its listbox) already used this Escape.
    if (event.isDefaultPrevented()) return;
    // preventDefault also stops the browser from turning this key press into
    // a "cancel" close request, so the parent's state stays the one source.
    event.preventDefault();
    onClose();
  };

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    // A file field inside the dialog fires its own bubbling "cancel" when the
    // picker is dismissed or the selection does not change.
    if (event.target !== event.currentTarget) return;
    // Close requests that are not an Escape keydown (Android back gesture).
    event.preventDefault();
    onClose();
  };

  const handleNativeClose = (event: SyntheticEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return;
    if (closingFromPropRef.current) {
      closingFromPropRef.current = false;
      return;
    }
    // The browser closed the dialog on its own (a close request it did not
    // let us cancel). Tell the parent so its state matches the DOM.
    onClose();
    setForcedCloses((count) => count + 1);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    // The dialog has no padding and the panel fills it, so the dialog element
    // itself is only ever the target when the ::backdrop was pressed.
    pressStartedOnBackdropRef.current = event.target === event.currentTarget;
  };

  const handleClick = (event: MouseEvent<HTMLDialogElement>) => {
    const startedOnBackdrop = pressStartedOnBackdropRef.current;
    pressStartedOnBackdropRef.current = false;
    // Not the second click of a double-click on a button that is gone.
    if (event.detail > 1) return;
    if (closeOnBackdrop && startedOnBackdrop && event.target === event.currentTarget) onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-modal="true"
      onKeyDown={handleKeyDown}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      className={`m-auto w-[calc(100%-2rem)] ${SIZE_CLASS[size]} max-h-[calc(100dvh-2rem)] overflow-hidden rounded-lg bg-white p-0 text-slate-900 shadow-xl`}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 p-4">
          <h2 id={titleId} className="text-lg font-semibold text-slate-900">
            {title}
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="-m-1.5 rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeblue)]"
          >
            <svg aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer ? (
          <div className="flex justify-end gap-3 border-t border-slate-200 p-4">{footer}</div>
        ) : null}
      </div>
    </dialog>
  );
}
