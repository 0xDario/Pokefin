import { hideUnfilteredResults } from "../lib/prerenderedControls";

/**
 * Put it first in the element with the prerendered results, until React has
 * applied the filters of the URL. Hides them when there are any, and offers a
 * reload when React does not come. A browser that cannot run the site's scripts
 * gets that offer every time, so there is a way to the whole list as well.
 */
export default function HideUnfilteredResults({ urlKeys }: { urlKeys: readonly string[] }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: hideUnfilteredResults(urlKeys) }} />
      {/* "" is this page with its filters, "?" without them. There is no React
          to handle a click: the script above does. */}
      <p data-url-late="" role="alert" className="hidden text-sm text-slate-600">
        The results could not be loaded.{" "}
        <a href="" className="inline-flex min-h-11 items-center px-1 font-semibold text-[var(--pf-pokeblue)] underline">
          Reload the page
        </a>{" "}
        <a href="?" className="inline-flex min-h-11 items-center px-1 font-semibold text-[var(--pf-pokeblue)] underline">
          Show all products
        </a>
      </p>
    </>
  );
}
