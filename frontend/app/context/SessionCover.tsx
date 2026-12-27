"use client";

import type { ReactNode, SyntheticEvent } from "react";

const ACCOUNT_PAGES = /^\/(portfolio|account|auth)(\/|$)/;
const TOOL_PAGES = /^\/(compare|box-calculator)(\/|$)/;

/** The tool at this address, if it holds nobody's file or recipe now (`data-personal`). */
export function emptyToolAt(path: string): string | null {
  return TOOL_PAGES.test(path) && !document.querySelector("[data-personal]") ? path : null;
}

/** Whether the page itself shows what belongs to an account. Elsewhere only the header does. */
export function showsAccountData(path: string, emptyTool: string | null): boolean {
  return ACCOUNT_PAGES.test(path) || (TOOL_PAGES.test(path) && path !== emptyTool);
}

/**
 * "page": all of it, "header": the account in the header. Hidden by globals.css,
 * not taken away: the visitor keeps the place on the page, an open dialog and
 * what was typed.
 */
export function holdBack(what: "page" | "header" | null): void {
  const root = document.documentElement;
  if (what) root.setAttribute("data-unconfirmed", what);
  else root.removeAttribute("data-unconfirmed");
}

/** Stable, so that it acts only when the cover comes and goes. */
const lieOverEverything = (cover: HTMLDialogElement) => {
  const focused = document.activeElement;
  holdBack("page");
  cover.showModal();
  return () => {
    // First, because nothing hidden can take the focus back.
    holdBack(null);
    cover.close();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  };
};

/** A browser can close a dialog on a second Escape without asking. */
const openAgain = ({ currentTarget }: SyntheticEvent<HTMLDialogElement>) => {
  if (currentTarget.isConnected && !currentTarget.open) currentTarget.showModal();
};

/**
 * Lies over a page until we know that its account is still signed in. A modal
 * dialog, because the page can have one open, and nothing beside that could be
 * clicked.
 */
export default function SessionCover({ children }: { children?: ReactNode }) {
  return (
    <dialog
      ref={lieOverEverything}
      data-session-cover
      aria-label="Checking your session"
      onCancel={(event) => event.preventDefault()}
      onClose={openAgain}
      className="visible m-0 flex h-dvh max-h-none w-screen max-w-none items-center justify-center bg-white p-4 focus:outline-hidden"
    >
      {children || (
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--pf-pokeball)]" />
      )}
    </dialog>
  );
}
