import type { Metadata } from "next";
import { NO_INDEX } from "../lib/site";

export const metadata: Metadata = {
  title: "My Portfolio",
  description: "Track the value and returns of your Pokémon sealed product collection.",
  robots: NO_INDEX,
};

export default function PortfolioLayout({ children }: { children: React.ReactNode }) {
  return children;
}
