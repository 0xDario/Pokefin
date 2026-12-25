"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { withNext } from "../lib/redirects";
import { linkClass } from "./authUi";

type Props = { href: string; children: string };

function LinkWithNext({ href, children }: Props) {
  const next = useSearchParams().get("next");
  return (
    <Link href={withNext(href, next)} className={linkClass}>
      {children}
    </Link>
  );
}

/**
 * From one sign-in page to another, keeping the page to return to afterwards
 * (`next`). Under its own Suspense, like every reader of the address on these
 * prerendered pages: the rest stays in the static HTML.
 */
export default function AuthLink(props: Props) {
  return (
    <Suspense
      fallback={
        <Link href={props.href} className={linkClass}>
          {props.children}
        </Link>
      }
    >
      <LinkWithNext {...props} />
    </Suspense>
  );
}
