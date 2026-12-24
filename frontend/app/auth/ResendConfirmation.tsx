"use client";

import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import CaptchaCheck from "./CaptchaCheck";
import { linkClass } from "./authUi";

/** "Send it again" for the confirmation email. The captcha loads only when it is asked for. */
export default function ResendConfirmation({ email, label }: { email: string; label: string }) {
  const { resendConfirmation } = useAuth();
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  const send = async (token: string | undefined) => {
    if (!token) return;
    const { error } = await resendConfirmation(email, token);
    setError(error?.message ?? null);
    setPhase(error ? "idle" : "sent");
  };

  if (phase === "sent") {
    return (
      <p role="status" className="text-sm">
        If this address is waiting to be confirmed, a new link is on its way. It can take a few
        minutes. Check your spam folder too.
      </p>
    );
  }
  return (
    <div className="text-sm">
      {error && (
        <p role="alert" className="mb-1 text-rose-700">
          {error}
        </p>
      )}
      {phase === "idle" ? (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setPhase("sending");
          }}
          className={linkClass}
        >
          {label}
        </button>
      ) : (
        <>
          <p role="status">Sending…</p>
          <CaptchaCheck onToken={send} />
        </>
      )}
    </div>
  );
}
