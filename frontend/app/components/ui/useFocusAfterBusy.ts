import { useLayoutEffect, useRef } from "react";

/**
 * Disabling a focused button makes the browser drop the focus to <body>. Call
 * this with the flag that disables it: when the flag clears and nothing else
 * took the focus, the control that had it gets it back, so a keyboard user can
 * try again after a failure.
 */
export function useFocusAfterBusy(busy: boolean) {
  const focusedRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const active = document.activeElement;
    if (busy) {
      // The browser moves the focus after this effect, so it is still here.
      focusedRef.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
      return;
    }
    const previous = focusedRef.current;
    focusedRef.current = null;
    if (previous?.isConnected && (active === null || active === document.body)) {
      previous.focus({ preventScroll: true });
    }
  }, [busy]);
}
