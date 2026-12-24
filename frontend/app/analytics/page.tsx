import type { Metadata } from "next";

// /stats permanently redirects here (next.config.ts), so this is the only URL
// that serves the set analytics page. Segment config (revalidate, dynamic) is
// NOT inherited through this re-export; declare it here if it is ever needed.
export { default } from "../stats/page";

export const metadata: Metadata = {
  title: "Set Analytics",
  description:
    "Rank Pokémon TCG sets by average and median returns, consistency and invest score, updated daily.",
};
