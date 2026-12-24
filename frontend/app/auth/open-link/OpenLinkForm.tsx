"use client";

import { useEffect, useState } from "react";
import { submitClass } from "../authUi";

/**
 * A plain form post, so it works before (or without) our script. The answer is
 * a full page load, which starts with the new session.
 */
export default function OpenLinkForm({ linkId, label }: { linkId: string; label: string }) {
  const [busy, setBusy] = useState(false);

  // Back can bring this page out of the browser's cache as it was left.
  useEffect(() => {
    const onShow = () => setBusy(false);
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  return (
    <form method="post" action="/auth/confirm" onSubmit={() => setBusy(true)}>
      <input type="hidden" name="link" value={linkId} />
      <button type="submit" disabled={busy} className={submitClass}>
        {busy ? "Opening…" : label}
      </button>
    </form>
  );
}
