"use client";

import type { ReactNode } from "react";

/**
 * The card usually takes the place of a form, and the focus goes with the form.
 * On the heading, a screen reader says how it ended.
 */
const takeLostFocus = (heading: HTMLElement | null) => {
  if (document.activeElement === document.body) heading?.focus();
};

export default function ResultHeading({ children }: { children: ReactNode }) {
  return (
    <h1
      ref={takeLostFocus}
      tabIndex={-1}
      className="scroll-my-20 text-2xl font-bold mb-3 text-slate-900 focus:outline-hidden"
    >
      {children}
    </h1>
  );
}
