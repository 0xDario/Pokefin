"use client";

import { type ComponentProps, Suspense } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { withNext } from "../lib/redirects";

type Props = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  href: "/auth/login" | "/auth/signup";
};

// Every page has its own address for the sign-in pages, twice as many as there
// are pages. None of them is worth a search engine's visit.
const FOR_CRAWLERS = { rel: "nofollow" } as const;

function LinkFromHere({ href, ...props }: Props) {
  const pathname = usePathname();
  const search = useSearchParams();
  // A sign-in page is never the page to return to. It knows which one is.
  const returnTo = pathname.startsWith("/auth/")
    ? search.get("next")
    : [pathname, search.toString()].filter(Boolean).join("?");
  return <Link {...props} {...FOR_CRAWLERS} prefetch={false} href={withNext(href, returnTo)} />;
}

/**
 * "Sign In" or "Sign Up", leading back to the page it is pressed on with its
 * filters. Under its own Suspense, because reading the query would take
 * everything around it out of the prerendered HTML. Until then it knows the
 * page, but not the filters.
 */
export default function SignInLink(props: Props) {
  const pathname = usePathname();
  return (
    <Suspense
      fallback={
        <Link {...props} {...FOR_CRAWLERS} prefetch={false} href={withNext(props.href, pathname)} />
      }
    >
      <LinkFromHere {...props} />
    </Suspense>
  );
}
