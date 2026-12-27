"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "../context/AuthContext";
import { forgetPortfolio } from "../lib/portfolioMemory";
import { clearUpload, holdsUpload } from "./sellerSession";

/**
 * Forgets the shop's file and the last portfolio when an account signs out or
 * another one takes its place: the next person at a shop's computer must not see
 * its costs. When the session ended by itself, as after a sign-out on another
 * device, /compare says why the file is gone. Rendered
 * by the root layout, because people sign out on every page. A visitor without
 * an account keeps the file, also when they then sign in.
 */
export default function UploadPrivacy() {
  const { user, sessionStatus, sessionNotice } = useAuth();
  const userId = user?.id ?? null;
  const lastUserId = useRef<string | null>(null);

  useEffect(() => {
    if (sessionStatus === "unknown") return;
    if (lastUserId.current !== null && lastUserId.current !== userId) {
      clearUpload({ wasSignedOut: sessionNotice !== null && holdsUpload() });
      forgetPortfolio();
    }
    lastUserId.current = userId;
  }, [sessionStatus, sessionNotice, userId]);

  return null;
}
