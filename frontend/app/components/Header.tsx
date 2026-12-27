"use client";

import { useState, useRef, useEffect, useLayoutEffect, type FocusEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "../context/AuthContext";
import { needsSession } from "../lib/redirects";
import { EarlyClickRecorder, replayEarlyClicks } from "./EarlyClicks";
import { CurrencySwitch } from "./ProductPrices/controls/CurrencySelector";
import SignInLink from "./SignInLink";

const NAV_LINKS = [
  { href: "/prices", label: "Prices" },
  { href: "/market", label: "Market View" },
  { href: "/analytics", label: "Set Analytics" },
  { href: "/compare", label: "Seller Tools" },
  { href: "/box-calculator", label: "Box Calculator" },
];

function PokeballMark({ className = "w-7 h-7" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      aria-hidden="true"
      role="img"
    >
      <defs>
        <linearGradient id="pf-pokeball-top" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ef4444" />
          <stop offset="100%" stopColor="#b91c1c" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="15" fill="#fff" stroke="#0f172a" strokeWidth="1.5" />
      <path
        d="M1 16 A15 15 0 0 1 31 16 Z"
        fill="url(#pf-pokeball-top)"
        stroke="#0f172a"
        strokeWidth="1.5"
      />
      <rect x="1" y="15" width="30" height="2" fill="#0f172a" />
      <circle cx="16" cy="16" r="4.5" fill="#fff" stroke="#0f172a" strokeWidth="1.5" />
      <circle cx="16" cy="16" r="1.8" fill="#0f172a" />
    </svg>
  );
}

export default function Header() {
  const { user, profile, loading, sessionStatus, signOut } = useAuth();
  // No skeleton (review F124). While the first session check is pending the
  // signed-out buttons render invisible, so the slot keeps its width and a
  // signed-in user never sees "Sign In" flash.
  const signedIn = sessionStatus === "authenticated" && user !== null;
  const authPending = loading && !signedIn;
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const dropdownButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const pathname = usePathname();

  // The currency and the menu button are on screen before they work.
  useLayoutEffect(() => replayEarlyClicks(headerRef.current), []);

  // A menu belongs to the page it was opened on. Back, for one, changes the
  // page without a click on any of its links. Adjusted during render, so the
  // new page never shows with the old menu over it.
  const [menuPathname, setMenuPathname] = useState(pathname);
  if (menuPathname !== pathname) {
    setMenuPathname(pathname);
    setDropdownOpen(false);
    setMobileMenuOpen(false);
  }

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (dropdownRef.current && !dropdownRef.current.contains(target)) {
        setDropdownOpen(false);
      }
      // The hamburger lives outside the panel. Without this guard a tap on the
      // X closes the menu on mousedown and the button's click then re-opens it.
      if (mobileMenuButtonRef.current?.contains(target)) return;
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setMobileMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Escape closes whichever menu is open and hands focus back to its trigger,
  // so keyboard users are not left on <body> after the panel unmounts.
  useEffect(() => {
    if (!mobileMenuOpen && !dropdownOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (mobileMenuOpen) {
        setMobileMenuOpen(false);
        mobileMenuButtonRef.current?.focus();
      }
      if (dropdownOpen) {
        setDropdownOpen(false);
        dropdownButtonRef.current?.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenuOpen, dropdownOpen]);

  // Tabbing out of an open menu closes it, or the focus would go on to buttons
  // hidden behind it. Without a relatedTarget nothing else took the focus: the
  // window lost it, or Safari was clicked on a link, which it does not focus.
  const handleBlur = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node)) return;
    if (!dropdownRef.current?.contains(next)) setDropdownOpen(false);
    if (!mobileMenuRef.current?.contains(next) && !mobileMenuButtonRef.current?.contains(next)) {
      setMobileMenuOpen(false);
    }
  };

  const handleSignOut = async () => {
    const from = window.location.pathname;
    const { error } = await signOut();
    setDropdownOpen(false);
    setMobileMenuOpen(false);
    // Still signed in: AuthNotice says so, and the page stays as it is.
    if (error) return;
    // Back must not return to a page that is no longer the visitor's. Such a
    // page goes home by itself, too (useSessionGate): two times replace is one
    // step in the history, whichever comes first.
    if (needsSession(window.location.pathname)) router.replace("/");
    // Whoever went on to another page while it took its time stays there.
    else if (window.location.pathname === from) router.push("/");
  };

  const displayName = profile?.username || user?.email?.split("@")[0] || "User";

  const isActive = (href: string) =>
    pathname === href || (href !== "/" && pathname?.startsWith(href));

  return (
    <header
      ref={headerRef}
      data-site-header
      onBlur={handleBlur}
      className="sticky top-0 z-50 bg-white border-b border-slate-200 shadow-[0_1px_0_rgba(15,23,42,0.04)]"
    >
      <EarlyClickRecorder />
      <div className="max-w-7xl mx-auto px-3 min-[300px]:px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          {/* Logo */}
          <div className="flex grow items-center gap-4 xl:gap-8">
            {/* As wide as the mark, growing by what is left over: with large text
                the name wraps below the edge, out of sight, and neither the menu
                button leaves the screen nor do the links cover the currency. */}
            <Link href="/" className="flex h-12 w-7 max-w-max grow flex-wrap gap-x-2 overflow-hidden group">
              <PokeballMark className="w-7 h-12 transition-transform group-hover:rotate-12" />
              <span className="flex h-12 items-center">
                <span className="text-xl font-extrabold tracking-tight text-slate-900">
                  Pok<span className="text-[var(--pf-pokeball)]">é</span>fin
                </span>
              </span>
            </Link>

            {/* Desktop Navigation. Below lg the five links do not fit beside the
                currency switch and the account, so they are in the menu. */}
            <nav className="hidden lg:flex items-center xl:gap-1 print:hidden">
              {NAV_LINKS.map((link) => {
                const active = isActive(link.href);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    aria-current={active ? "page" : undefined}
                    className={`relative whitespace-nowrap px-2.5 py-2 text-sm font-semibold transition-colors xl:px-3 ${
                      active
                        ? "text-[var(--pf-pokeball)]"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {link.label}
                    {active && (
                      <span className="absolute inset-x-2.5 xl:inset-x-3 -bottom-[1px] h-0.5 bg-[var(--pf-pokeball)] rounded-full" />
                    )}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2 lg:gap-3 print:hidden">
            {/* The box calculator has its own, which also converts what the
                visitor typed. */}
            {!pathname?.startsWith("/box-calculator") && <CurrencySwitch compact />}

            {/* Desktop Auth */}
            <div className="hidden lg:flex items-center">
              {signedIn && user ? (
                <div data-account className="relative" ref={dropdownRef}>
                  <button
                    ref={dropdownButtonRef}
                    type="button"
                    onClick={() => setDropdownOpen((open) => !open)}
                    aria-expanded={dropdownOpen}
                    aria-controls={dropdownOpen ? "user-menu" : undefined}
                    className="flex items-center gap-2.5 text-sm font-semibold text-slate-700 hover:text-slate-900 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeball)] focus-visible:ring-offset-2 rounded-full px-1.5 py-1.5"
                  >
                    <div className="w-8 h-8 shrink-0 rounded-full bg-gradient-to-br from-[var(--pf-pokeball)] to-[var(--pf-pokeball-strong)] flex items-center justify-center text-white font-bold shadow-sm">
                      {displayName.charAt(0).toUpperCase()}
                    </div>
                    {/* The whole name is in the menu. */}
                    <span className="max-w-28 truncate xl:max-w-80">{displayName}</span>
                    <svg
                      aria-hidden="true"
                      className={`w-4 h-4 shrink-0 text-slate-400 transition-transform duration-200 ${
                        dropdownOpen ? "rotate-180" : ""
                      }`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>

                  {dropdownOpen && (
                    <div id="user-menu" className="absolute right-0 mt-2 w-60 bg-white rounded-xl shadow-lg ring-1 ring-slate-200 py-1 z-50">
                      <div className="px-4 py-3 border-b border-slate-100 break-words">
                        <p className="text-sm font-semibold text-slate-900">{displayName}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{user.email}</p>
                      </div>
                      <div className="py-1">
                        <Link
                          href="/portfolio"
                          onClick={() => setDropdownOpen(false)}
                          className="flex items-center gap-3 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                        >
                          <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                          </svg>
                          My Portfolio
                        </Link>
                        <Link
                          href="/account"
                          onClick={() => setDropdownOpen(false)}
                          className="flex items-center gap-3 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                        >
                          <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          </svg>
                          Account Settings
                        </Link>
                      </div>
                      <div className="border-t border-slate-100 py-1">
                        <button
                          onClick={handleSignOut}
                          className="w-full text-left flex items-center gap-3 px-4 py-2 text-sm text-[var(--pf-pokeball)] hover:bg-rose-50"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                          </svg>
                          Sign Out
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className={`flex items-center gap-3${authPending ? " invisible" : ""}`}
                  aria-hidden={authPending ? true : undefined}
                >
                  <SignInLink
                    href="/auth/login"
                    className="text-sm font-semibold text-slate-700 hover:text-slate-900 px-3 py-2"
                  >
                    Sign In
                  </SignInLink>
                  <SignInLink
                    href="/auth/signup"
                    className="text-sm font-semibold bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white px-4 py-2 rounded-lg transition-colors shadow-sm"
                  >
                    Sign Up
                  </SignInLink>
                </div>
              )}
            </div>

            {/* Mobile menu button */}
            <div className="flex lg:hidden">
              <button
                ref={mobileMenuButtonRef}
                type="button"
                onClick={() => setMobileMenuOpen((open) => !open)}
                aria-expanded={mobileMenuOpen}
                aria-controls={mobileMenuOpen ? "mobile-nav" : undefined}
                className="rounded-md p-2 text-slate-700 hover:text-slate-900 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeball)] focus-visible:ring-offset-2"
              >
                <span className="sr-only">
                  {mobileMenuOpen ? "Close main menu" : "Open main menu"}
                </span>
                {mobileMenuOpen ? (
                  <svg aria-hidden="true" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                ) : (
                  <svg aria-hidden="true" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile Menu. Scrolls by itself: the header is sticky, so scrolling the
          page would never bring its last items onto a low screen. The padding
          keeps what is focused below the one of the page in globals.css. */}
      {mobileMenuOpen && (
        <div
          id="mobile-nav"
          className="lg:hidden print:hidden border-t border-slate-200 bg-white shadow-lg absolute w-full left-0 z-40 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain scroll-pt-4"
          ref={mobileMenuRef}
        >
          <div className="pt-2 pb-3 space-y-1 px-4">
            {NAV_LINKS.map((link) => {
              const active = isActive(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`block px-3 py-2 rounded-md text-base font-semibold ${
                    active
                      ? "bg-rose-50 text-[var(--pf-pokeball)]"
                      : "text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </div>

          <div className="pt-4 pb-4 border-t border-slate-200 px-4">
            {signedIn && user ? (
              <div data-account className="space-y-1">
                <div className="flex items-center px-3 mb-3">
                  <div className="w-10 h-10 shrink-0 rounded-full bg-gradient-to-br from-[var(--pf-pokeball)] to-[var(--pf-pokeball-strong)] flex items-center justify-center text-white font-bold">
                    {displayName.charAt(0).toUpperCase()}
                  </div>
                  <div className="ml-3 min-w-0 break-words">
                    <div className="text-base font-semibold text-slate-900">{displayName}</div>
                    <div className="text-sm text-slate-500 mt-0.5">{user.email}</div>
                  </div>
                </div>
                <Link
                  href="/portfolio"
                  onClick={() => setMobileMenuOpen(false)}
                  className="block px-3 py-2 rounded-md text-base font-semibold text-slate-700 hover:bg-slate-50"
                >
                  My Portfolio
                </Link>
                <Link
                  href="/account"
                  onClick={() => setMobileMenuOpen(false)}
                  className="block px-3 py-2 rounded-md text-base font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Account Settings
                </Link>
                <button
                  onClick={handleSignOut}
                  className="block w-full text-left px-3 py-2 rounded-md text-base font-semibold text-[var(--pf-pokeball)] hover:bg-rose-50"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <div
                className={`grid grid-cols-2 gap-3 px-3${authPending ? " invisible" : ""}`}
                aria-hidden={authPending ? true : undefined}
              >
                <SignInLink
                  href="/auth/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-center px-4 py-2 border border-slate-300 rounded-md text-sm font-semibold text-slate-700 bg-white hover:bg-slate-50"
                >
                  Sign In
                </SignInLink>
                <SignInLink
                  href="/auth/signup"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center justify-center px-4 py-2 rounded-md text-sm font-semibold text-white bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)]"
                >
                  Sign Up
                </SignInLink>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
