"use client";

import { useEffect, useRef } from "react";

/**
 * Why a form was refused. Put it right above the submit button. Every new
 * `error` object takes the focus, which also brings it on the screen: the
 * visitor may have sent the form from a field far away, and the button is
 * switched off while the form is on its way, so the focus would be lost. The
 * scroll margins keep clear of the header and leave room for the button.
 */
export default function FormError({ error }: { error: { message: string } | null }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.focus();
  }, [error]);
  if (!error) return null;
  return (
    <div
      ref={box}
      role="alert"
      tabIndex={-1}
      className="scroll-my-20 bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-lg mb-4 text-sm focus:outline-none"
    >
      {error.message}
    </div>
  );
}
