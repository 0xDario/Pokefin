"use client";

import { useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import CaptchaCheck from "./CaptchaCheck";
import { linkClass } from "./authUi";
import { useEmailWait } from "./useEmailWait";

/** "Send it again" for the confirmation email. The captcha loads only when it is asked for. */
export default function ResendConfirmation({ email, label }: { email: string; label: string }) {
  const { resendConfirmation } = useAuth();
  const [phase, setPhase] = useState<"idle" | "checking" | "sending">("idle");
  const [sent, setSent] = useState(false);
  const { waiting, start: startWaiting } = useEmailWait();
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const send = async (token: string | undefined) => {
    if (!token) return;
    setPhase("sending");
    const { error } = await resendConfirmation(email, token);
    setError(error?.message ?? null);
    setPhase("idle");
    if (error) return;
    setSent(true);
    startWaiting();
  };

  return (
    <div ref={box} tabIndex={-1} className="text-sm focus:outline-hidden">
      {error && (
        <p role="alert" className="mb-1 text-rose-700">
          {error}
        </p>
      )}
      {sent && (
        <p role="status">
          If this address is waiting to be confirmed, use the newest link we sent. We send at most
          one a minute, and it can take a few minutes. Check your spam folder too.
        </p>
      )}
      {waiting ? null : phase === "idle" ? (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setPhase("checking");
            box.current?.focus(); // the button goes away
          }}
          className={linkClass}
        >
          {label}
        </button>
      ) : (
        <>
          {/* Until there is a token, nothing is sent. CaptchaCheck says what it waits for. */}
          <p role="status">{phase === "sending" && "Sending…"}</p>
          <CaptchaCheck onToken={send} />
        </>
      )}
    </div>
  );
}
