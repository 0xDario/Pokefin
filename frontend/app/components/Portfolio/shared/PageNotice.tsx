import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

export const NOTICE_BUTTON =
  "rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 aria-disabled:opacity-60";

/** Something on this page needs attention. Gives the focus of its buttons to `focusNext` when it goes. */
export default function PageNotice({ text, focusNext, children }: {
  text: string;
  focusNext: RefObject<HTMLElement | null>;
  /** Its buttons. */
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const notice = ref.current;
    const next = focusNext.current;
    return () => {
      if (notice?.contains(document.activeElement)) next?.focus({ preventScroll: true });
    };
  }, [focusNext]);
  return (
    <div
      ref={ref}
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <p role="alert" className="min-w-0 flex-1 basis-60 break-words">
        {text}
      </p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
