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
import { useFocusAfterBusy } from "./useFocusAfterBusy";

export interface ConfirmDialogProps {
  /** Short question, e.g. "Delete this holding?". Becomes the dialog's accessible name. */
  title: string;
  /** Consequence text. Becomes the dialog's accessible description. */
  children: ReactNode;
  /** Verb phrase on the confirm button, e.g. "Delete holding". */
  confirmLabel: string;
  /** Confirm button text while `busy`, e.g. "Deleting…". Defaults to confirmLabel. */
  busyLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  /** While true, both buttons are disabled and every dismissal path is ignored. */
  busy?: boolean;
  /** Fixed, user-facing failure text shown inside the dialog (never a raw error message). */
  error?: string | null;
  /** When set, the confirm button stays disabled until the user types this text, in capitals or not. */
  confirmText?: string;
  /** Gets the focus when the control that opened the dialog no longer exists, e.g. a deleted row's button. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  /** Called on Cancel, Escape, a backdrop click or a browser-forced close (never while busy). The parent unmounts the dialog. */
  onDismiss: () => void;
}

/**
 * Accessible confirmation for destructive actions (review F103). It replaces
 * the browser's native confirm and alert popups. Mounting opens a native modal
 * <dialog> (focus containment, inert page); unmounting closes it and returns
 * focus to the control that was focused before it opened.
 */
export default function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  cancelLabel = "Cancel",
  tone = "danger",
  busy = false,
  error = null,
  confirmText,
  fallbackFocusRef,
  onConfirm,
  onDismiss,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set when this component closes the dialog itself (unmount, or the
  // StrictMode effect re-run), so the resulting "close" event is ignored.
  const closingFromEffectRef = useRef(false);
  // A press that started inside the panel (e.g. selecting the typed text)
  // and ended on the backdrop must not dismiss.
  const pressStartedOnBackdropRef = useRef(false);
  const titleId = useId();
  const bodyId = useId();
  const inputId = useId();
  const [typed, setTyped] = useState("");
  useFocusAfterBusy(busy);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Read when the dialog closes: the control may only have appeared by then.
    const focusFallback = () => fallbackFocusRef?.current?.focus();
    if (!dialog.open) dialog.showModal();
    // React 19 runs autoFocus at commit, before this effect, while the dialog
    // is still closed, so it would be a no-op. Focus here instead.
    (inputRef.current ?? cancelRef.current)?.focus();
    return () => {
      if (dialog.open) {
        closingFromEffectRef.current = true;
        dialog.close();
      }
      if (opener?.isConnected) opener.focus();
      else focusFallback();
    };
  }, [fallbackFocusRef]);

  const typedOk = confirmText === undefined || typed.trim().toUpperCase() === confirmText.toUpperCase();

  const requestDismiss = () => {
    if (!busy) onDismiss();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    // preventDefault also stops the browser from turning this key press into
    // a cancel/close request, so React state stays the one source of truth.
    event.preventDefault();
    requestDismiss();
  };

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    // Close requests that are not an Escape keydown (Android back gesture).
    event.preventDefault();
    requestDismiss();
  };

  const handleNativeClose = () => {
    if (closingFromEffectRef.current) {
      closingFromEffectRef.current = false;
      return;
    }
    // The browser closed the dialog without a cancelable request (for
    // example a second Escape with no user activation in between). Keep the
    // DOM and the parent's state in agreement.
    if (busy) {
      dialogRef.current?.showModal();
      return;
    }
    onDismiss();
  };

  const handlePointerDown = (event: PointerEvent<HTMLDialogElement>) => {
    // The <dialog> has no padding and the panel fills it, so the dialog element
    // itself is only ever the target when the ::backdrop was pressed.
    pressStartedOnBackdropRef.current = event.target === event.currentTarget;
  };

  const handleClick = (event: MouseEvent<HTMLDialogElement>) => {
    const startedOnBackdrop = pressStartedOnBackdropRef.current;
    pressStartedOnBackdropRef.current = false;
    if (startedOnBackdrop && event.target === event.currentTarget) requestDismiss();
  };

  const confirmClass =
    tone === "danger"
      ? "bg-rose-600 hover:bg-rose-700"
      : "bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)]";

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onKeyDown={handleKeyDown}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-slate-200 bg-white p-0 text-left shadow-xl backdrop:bg-slate-900/50"
    >
      <div className="p-6">
        <h2 id={titleId} className="text-lg font-semibold text-slate-900">
          {title}
        </h2>
        <div id={bodyId} className="mt-2 space-y-2 text-sm text-slate-600">
          {children}
        </div>

        {confirmText !== undefined && (
          <div className="mt-4">
            <label htmlFor={inputId} className="block text-sm font-medium text-slate-700">
              {/* Another word from the browser's translation would not be accepted. */}
              Type <span translate="no" className="font-mono font-semibold">{confirmText}</span> to confirm
            </label>
            <input
              id={inputId}
              ref={inputRef}
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={typed}
              disabled={busy}
              onChange={(e) => setTyped(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)]"
            />
          </div>
        )}

        {error && (
          <p role="alert" className="mt-4 text-sm text-rose-600">
            {error}
          </p>
        )}

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelRef}
            type="button"
            onClick={requestDismiss}
            disabled={busy}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || !typedOk}
            className={`rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${confirmClass}`}
          >
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
