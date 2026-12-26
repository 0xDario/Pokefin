"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { loginPathWithNext } from "../lib/redirects";
import { useAuth } from "./AuthContext";

/**
 * For pages behind sign-in: leaves the page when its session ends. A visitor
 * who signs out (or deletes the account) goes to the home page. Anyone else
 * goes to the login form, and back to `returnTo` after signing in.
 *
 * proxy.ts already redirects signed-out requests on the server. This handles a
 * session that ends while the page is open and a page restored by Back, and
 * acts only on an authoritative answer: never on a network error, 429 or 5xx.
 */
export function useSessionGate(returnTo: string): void {
  const { sessionStatus, signedOutHere } = useAuth();
  const router = useRouter();
  // The visitor can have signed out before this page opened (Back). Only a
  // sign-out that happened on it leads to the home page.
  const wasSignedIn = useRef(false);

  useEffect(() => {
    if (sessionStatus === "authenticated") wasSignedIn.current = true;
    if (sessionStatus !== "anonymous") return;
    // replace, not push: Back must not return to a page that sends the visitor
    // on again.
    router.replace(wasSignedIn.current && signedOutHere ? "/" : loginPathWithNext(returnTo));
  }, [sessionStatus, signedOutHere, returnTo, router]);
}
