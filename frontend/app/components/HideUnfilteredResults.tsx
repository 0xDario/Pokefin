import { hideUnfilteredResults } from "../lib/prerenderedControls";

/**
 * Put it first in the element with the prerendered results, until React has
 * applied the filters of the URL. Hides them when there are any, and offers a
 * reload when React does not come.
 */
export default function HideUnfilteredResults({ urlKeys }: { urlKeys: readonly string[] }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: hideUnfilteredResults(urlKeys) }} />
      {/* A plain link, as there is no React to handle a click. "" is this page with its filters. */}
      <p data-url-late="" role="alert" className="hidden text-sm text-slate-600">
        The results could not be loaded.{" "}
        <a href="" className="inline-flex min-h-11 items-center px-1 font-semibold text-[var(--pf-pokeblue)] underline">
          Reload the page
        </a>
      </p>
    </>
  );
}
