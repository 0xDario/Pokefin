"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";

/** How long the check may take before we offer a way out. */
export const CAPTCHA_PATIENCE_MS = 10_000;
/** The check usually finishes sooner, and then needs no words. */
const EXPLAIN_AFTER_MS = 1_500;

/** Cloudflare's box is this wide, or 150 px in its compact form. */
const FULL_WIDTH_PX = 300;
const COMPACT = { size: "compact" } as const;

const SCRIPT_ID = "cf-turnstile-script";

type Phase = "checking" | "slow" | "waiting_for_visitor" | "passed" | "failed";

export interface CaptchaHandle {
  /** Tokens work once: ask for a new one after every request that sent one. */
  reset: () => void;
}

/**
 * The Cloudflare check in front of our forms. Reports a token when the visitor
 * passed and `undefined` while there is none. When the check cannot load (an ad
 * blocker, a company network) it says so and offers to try again, instead of
 * leaving a dead button.
 */
export default function CaptchaCheck({
  onToken,
  ref,
}: {
  onToken: (token: string | undefined) => void;
  ref?: Ref<CaptchaHandle>;
}) {
  const [phase, setPhase] = useState<Phase>("checking");
  const [attempt, setAttempt] = useState(0);
  // Measured before Cloudflare draws its box. Null: not measured yet.
  const [isNarrow, setIsNarrow] = useState<boolean | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    box.current = el;
    if (el) setIsNarrow(el.clientWidth < FULL_WIDTH_PX);
  }, []);
  const widget = useRef<TurnstileInstance | undefined>(undefined);

  useEffect(() => {
    if (phase !== "checking" && phase !== "slow") return;
    const timer = setTimeout(
      () => setPhase(phase === "checking" ? "slow" : "failed"),
      phase === "checking" ? EXPLAIN_AFTER_MS : CAPTCHA_PATIENCE_MS - EXPLAIN_AFTER_MS
    );
    return () => clearTimeout(timer);
  }, [phase, attempt]);

  useImperativeHandle(ref, () => ({
    reset: () => {
      onToken(undefined);
      setPhase("checking");
      widget.current?.reset();
    },
  }));

  const fail = () => {
    onToken(undefined);
    setPhase("failed");
  };

  const retry = () => {
    // A script that failed to load is never requested again while its tag exists.
    if (!window.turnstile) document.getElementById(SCRIPT_ID)?.remove();
    setPhase("checking");
    setAttempt((n) => n + 1);
    box.current?.focus(); // the button goes away
  };

  return (
    <div ref={measure} tabIndex={-1} className="focus:outline-hidden">
      {isNarrow !== null && (
        <Turnstile
          key={attempt}
          ref={widget}
          siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
          options={isNarrow ? COMPACT : undefined}
          scriptOptions={{ id: SCRIPT_ID, onError: fail }}
          onSuccess={(token) => {
            onToken(token);
            setPhase("passed");
          }}
          onExpire={() => {
            // Cloudflare starts a new check by itself.
            onToken(undefined);
            setPhase("checking");
          }}
          onBeforeInteractive={() => setPhase("waiting_for_visitor")}
          onError={fail}
          onUnsupported={fail}
        />
      )}
      {phase === "slow" && (
        <p role="status" className="mt-2 text-sm text-slate-500">
          Checking that you&apos;re not a bot…
        </p>
      )}
      {phase === "failed" && (
        <div role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <p>
            The security check could not load. Turn off your ad blocker for this page or try another
            network, then try again.
          </p>
          <button type="button" onClick={retry} className="mt-2 font-semibold underline">
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
