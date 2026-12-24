import type { Metadata } from "next";
import { NO_INDEX } from "../../lib/site";

export const metadata: Metadata = {
  title: "Create an account",
  description: "Create a free Pokéfin account to track your sealed product portfolio.",
  robots: NO_INDEX,
};

export default function SignUpLayout({ children }: { children: React.ReactNode }) {
  return children;
}
