import type { Metadata } from "next";
import { NO_INDEX } from "../lib/site";

export const metadata: Metadata = {
  title: "Account settings",
  description: "Manage your Pokéfin username, password and data.",
  robots: NO_INDEX,
};

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return children;
}
