"use client";

export interface AuthNoticeContent {
  /** "alert" when the visitor has to do something about it. */
  tone: "alert" | "status";
  text: string;
}

/**
 * One line about the session that has to survive a change of page, such as a
 * sign-out that failed. It stays until the visitor closes it or it stops being true.
 * It lies over the page, and its border, unlike a ring, is there in a contrast theme too.
 */
export default function AuthNotice({ tone, text, onDismiss }: AuthNoticeContent & { onDismiss: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 pointer-events-none">
      <div
        role={tone}
        className={`pointer-events-auto flex max-w-md items-start gap-3 rounded-lg bg-white px-4 py-3 text-sm shadow-lg border ${
          tone === "alert" ? "text-rose-700 border-rose-300" : "text-slate-800 border-slate-300"
        }`}
      >
        <p>{text}</p>
        <button
          type="button"
          onClick={onDismiss}
          className="-my-1 -mr-2 shrink-0 rounded px-2 py-1 font-semibold text-[var(--pf-pokeblue)] hover:text-[var(--pf-pokeblue-strong)]"
        >
          Close
        </button>
      </div>
    </div>
  );
}
