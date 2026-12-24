import type { ReactNode } from "react";

/** Building blocks shared by the sign-in, sign-up and password pages. */

function PokeballGlyph() {
  return (
    <svg viewBox="0 0 32 32" className="w-10 h-10" aria-hidden="true">
      <circle cx="16" cy="16" r="15" fill="#fff" stroke="#0f172a" strokeWidth="1.5" />
      <path d="M1 16 A15 15 0 0 1 31 16 Z" fill="#dc2626" stroke="#0f172a" strokeWidth="1.5" />
      <rect x="1" y="15" width="30" height="2" fill="#0f172a" />
      <circle cx="16" cy="16" r="4.5" fill="#fff" stroke="#0f172a" strokeWidth="1.5" />
      <circle cx="16" cy="16" r="1.8" fill="#0f172a" />
    </svg>
  );
}

export const labelClass =
  "block text-xs font-semibold uppercase tracking-wide text-slate-500 mb-1.5";
export const fieldClass =
  "w-full px-3.5 py-2.5 border border-slate-300 rounded-lg text-sm text-slate-900 bg-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] transition-colors";
export const linkClass =
  "font-semibold text-[var(--pf-pokeblue)] hover:text-[var(--pf-pokeblue-strong)]";
const buttonClass =
  "bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-semibold py-2.5 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm";
export const submitClass = `w-full px-4 ${buttonClass}`;
export const actionClass = `inline-block px-6 ${buttonClass}`;

function Shell({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-3 py-4 sm:px-4">
      <div className="w-full max-w-md">
        <div className={`bg-white rounded-2xl shadow-sm ring-1 ring-slate-200 px-4 py-6 sm:p-8 ${className}`}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** A card with a form in it. */
export function FormCard({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <Shell>
      <div className="flex flex-col items-center mb-6">
        <PokeballGlyph />
        <h1 className="mt-3 text-2xl font-bold text-slate-900 text-center">{title}</h1>
        {intro && <p className="mt-1 text-sm text-slate-500 text-center">{intro}</p>}
      </div>
      {children}
    </Shell>
  );
}

const ICONS = {
  ok: ["✓", "bg-emerald-100 text-emerald-700"],
  mail: ["✉", "bg-blue-100 text-[var(--pf-pokeblue)]"],
  problem: ["!", "bg-rose-100 text-[var(--pf-loss-text)] font-bold"],
} as const;

/** A card that says how something ended, and what to do next. */
export function ResultCard({ icon, title, children }: { icon: keyof typeof ICONS; title: string; children: ReactNode }) {
  const [glyph, colours] = ICONS[icon];
  return (
    <Shell className="text-center">
      <div
        aria-hidden="true"
        className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center text-2xl mb-4 ${colours}`}
      >
        {glyph}
      </div>
      <h1 className="text-2xl font-bold mb-3 text-slate-900">{title}</h1>
      <div className="space-y-4 text-slate-600">{children}</div>
    </Shell>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-lg mb-4 text-sm">
      {message}
    </div>
  );
}

export function LoadingCard({ text = "Loading…" }: { text?: string }) {
  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center p-4">
      <div className="text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--pf-pokeball)] mx-auto" />
        <p className="mt-4 text-slate-500">{text}</p>
      </div>
    </div>
  );
}
