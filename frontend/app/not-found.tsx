import type { Metadata } from "next";
import NotFoundPanel from "./components/NotFoundPanel";

// Next adds <meta name="robots" content="noindex"> to 404 responses itself.
// canonical: null removes the layout's "./" canonical, which on the
// prerendered 404 would otherwise point at https://<host>/_not-found.
export const metadata: Metadata = {
  title: "Page not found",
  alternates: { canonical: null },
};

export default function NotFound() {
  return (
    <NotFoundPanel
      title="We couldn't find that page"
      message="The link may be mistyped or out of date. Search the catalog or pick a page below."
    />
  );
}
