"use client";

import { useLayoutEffect, useRef } from "react";

interface RetryNoticeProps {
  text: string;
  /** Another try is on its way. */
  busy: boolean;
  onRetry: () => void;
  action?: string;
  className?: string;
}

/**
 * Says what could not be loaded, and offers another try. When that works the
 * notice goes away: if its button had the keyboard focus, what is around it
 * gets the focus, so the next Tab goes on from there.
 */
export default function RetryNotice({ text, busy, onRetry, action = "Try again", className = "" }: RetryNoticeProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const notice = ref.current;
    return () => {
      if (!notice?.contains(document.activeElement)) return;
      const around: HTMLElement[] = [];
      for (let el = notice.parentElement; el; el = el.parentElement) around.push(el);
      // After React has removed the notice, perhaps with some of these.
      queueMicrotask(() => {
        const next = around.find((el) => el.isConnected);
        if (!next || next === document.body) return;
        next.tabIndex = -1;
        next.style.outline = "none";
        next.focus({ preventScroll: true });
      });
    };
  }, []);

  return (
    <div ref={ref} className={`text-sm text-slate-600 ${className}`}>
      <span role="alert">{text}</span>{" "}
      {/* Not disabled while it loads: that would drop the keyboard focus. */}
      <button
        type="button"
        onClick={() => !busy && onRetry()}
        aria-disabled={busy}
        className="min-h-11 px-1 font-semibold text-[var(--pf-pokeblue)] underline aria-disabled:opacity-60"
      >
        {busy ? "Loading…" : action}
      </button>
    </div>
  );
}
