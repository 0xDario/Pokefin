"use client";

import { useEffect, useRef } from "react";

/**
 * A form's error message. It scrolls into view when it appears or changes: in
 * a dialog on a phone it can render below the visible part, and the button
 * then seems to do nothing.
 */
export default function FormAlert({ message, className }: { message: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // scrollIntoView is missing in jsdom, hence the optional call.
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [message]);
  return (
    <div ref={ref} role="alert" className={className}>
      {message}
    </div>
  );
}
